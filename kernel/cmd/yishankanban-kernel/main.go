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
	flag.Parse()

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
