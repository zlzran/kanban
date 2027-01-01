package main

// Windows has no system IANA zoneinfo tree. Reminder plans and calendar
// queries use the IANA time zone supplied by Electron.
import _ "time/tzdata"
