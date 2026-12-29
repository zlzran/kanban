package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"yishankanban/kernel/internal/server"
	"yishankanban/kernel/internal/workspace"
)

var version = "dev"

func main() {
	listenAddress := flag.String("listen", "127.0.0.1:0", "loopback address for the local kernel")
	workspacePath := flag.String("workspace", "", "existing YishanKanban SQLite workspace to open read-only")
	allowWrites := flag.Bool("allow-writes", false, "enable implemented kernel write commands")
	parentPID := flag.Int("parent-pid", 0, "stop when the launching desktop process exits")
	export := flag.String("export-bootstrap", "", "new file for a sanitized bootstrap")
	inspect := flag.Bool("inspect-bootstrap", false, "list referenced images in a downloaded workspace")
	identity := flag.String("sync-id", "", "expected workspace sync identity")
	restore := flag.String("restore-through", "", "per-device checkpoint sequences for new replica")
	catalog := flag.Bool("catalog", false, "read workspace catalog before switching")
	create := flag.String("create-local", "", "create an offline workspace with this name")
	upgrade := flag.Bool("upgrade-local", false, "upgrade an existing workspace before opening")
	archive := flag.Bool("archive-superseded", false, "archive conflicts covered by strictly newer field revisions")
	flag.Parse()
	if *archive {
		if !*allowWrites || *identity == "" || *workspacePath == "" || *create != "" || *upgrade || *catalog || *inspect || *export != "" || *restore != "" {
			log.Fatal("invalid maintenance flags")
		}
		check, err := workspace.OpenReadOnly(*workspacePath)
		if err != nil {
			log.Fatal(err)
		}
		id, err := check.SyncIdentity()
		check.Close()
		if err != nil || id.WorkspaceID != *identity {
			log.Fatal("workspace identity mismatch")
		}
		r, err := workspace.OpenReadWrite(*workspacePath)
		if err != nil {
			log.Fatal(err)
		}
		defer r.Close()
		n, err := r.ArchiveSupersededConflicts(*identity)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("archived=%d\n", n)
		return
	}
	if *create != "" || *upgrade {
		if !*allowWrites || *workspacePath == "" || (*create != "" && *upgrade) {
			log.Fatal("invalid provisioning flags")
		}
		if *upgrade {
			r, err := workspace.OpenReadWrite(*workspacePath)
			if err != nil {
				log.Fatal(err)
			}
			if err = r.Close(); err != nil {
				log.Fatal(err)
			}
		} else if !workspace.CreateLocalWorkspace(*workspacePath, *identity, *create) {
			log.Fatal("workspace creation failed")
		}
		return
	}
	if *catalog {
		r, err := workspace.OpenReadOnly(*workspacePath)
		if err != nil {
			log.Fatal(err)
		}
		defer r.Close()
		snapshot, release, err := r.ReadSnapshot(context.Background())
		if err != nil {
			log.Fatal(err)
		}
		defer release()
		data, err := snapshot.WorkspaceCatalog()
		if err != nil {
			log.Fatal(err)
		}
		if err = json.NewEncoder(os.Stdout).Encode(data); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *export != "" || *inspect {
		if err := bootstrap(*workspacePath, *identity, *export, *restore); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *parentPID > 0 {
		go func() {
			for os.Getppid() == *parentPID {
				time.Sleep(time.Second)
			}
			_ = syscall.Kill(os.Getpid(), syscall.SIGTERM)
		}()
	}

	token := os.Getenv("YISHANKANBAN_KERNEL_TOKEN")
	if token == "" {
		log.Fatal("YISHANKANBAN_KERNEL_TOKEN is required")
	}

	listener, err := net.Listen("tcp", *listenAddress)
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()

	var repository *workspace.Repository
	if *workspacePath != "" {
		if *allowWrites {
			repository, err = workspace.OpenReadWrite(*workspacePath)
		} else {
			repository, err = workspace.OpenReadOnly(*workspacePath)
		}
		if err != nil {
			log.Fatal("workspace could not be opened")
		}
		repository.EnableStatisticsCache(*workspacePath)
		defer repository.Close()
	} else if *allowWrites {
		log.Fatal("--allow-writes requires --workspace")
	}

	httpServer := &http.Server{
		Handler:           server.New(server.Config{Token: token, KernelVersion: version, Workspace: repository}),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       30 * time.Second,
	}

	ready := struct {
		Type            string `json:"type"`
		Address         string `json:"address"`
		ProtocolVersion int    `json:"protocolVersion"`
	}{Type: "ready", Address: listener.Addr().String(), ProtocolVersion: 1}
	if err := json.NewEncoder(os.Stdout).Encode(ready); err != nil {
		log.Fatal(err)
	}

	shutdownSignal, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if repository != nil && *allowWrites {
		go func() {
			select {
			case <-shutdownSignal.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				ctx, cancel := context.WithTimeout(shutdownSignal, 30*time.Second)
				defer cancel()
				if err := repository.WarmStatistics(ctx); err != nil && ctx.Err() == nil {
					log.Print("statistics warmup deferred")
				}
				if ctx.Err() == nil {
					_ = repository.WarmProjectStatus(ctx)
				}
			}
		}()
	}
	go func() {
		<-shutdownSignal.Done()
		context, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(context); err != nil {
			log.Printf("kernel shutdown: %v", err)
		}
	}()

	if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func bootstrap(path, id, output, through string) error {
	if output == "" {
		names, err := workspace.InspectBootstrapImages(path, id)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(names)
	}
	r, err := workspace.OpenReadOnly(path)
	if err != nil {
		return err
	}
	defer r.Close()
	identity, err := r.SyncIdentity()
	if err != nil {
		return err
	}
	if id == "" || identity.WorkspaceID != id {
		return workspace.ErrConflict
	}

	if through == "" {
		return r.ExportBootstrap(output)
	}
	var sequences map[string]int64
	if json.Unmarshal([]byte(through), &sequences) != nil || sequences == nil {
		return workspace.ErrInvalidWorkspace
	}
	return r.RestoreBootstrap(output, sequences)

}
