package main

import (
	"encoding/json"
	"fmt"
	"os"

	"smart-attendance/internal/modules/backup"
)

func main() {
	dir := os.Getenv("BACKUP_DIR")
	if dir == "" {
		dir = ".smart-attendance-backups"
	}
	st, err := backup.NewLocalStorage(dir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "backup storage error: %v\n", err)
		os.Exit(1)
	}
	cmd := "list"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "list":
		list, err := st.List()
		if err != nil {
			fmt.Fprintf(os.Stderr, "list error: %v\n", err)
			os.Exit(1)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(map[string]any{"count": len(list), "backups": list})
	case "verify":
		if len(os.Args) < 3 {
			fmt.Fprintln(os.Stderr, "usage: backup verify <backupId>")
			os.Exit(1)
		}
		raw, meta, err := st.Get(os.Args[2])
		if err != nil {
			fmt.Fprintf(os.Stderr, "get error: %v\n", err)
			os.Exit(1)
		}
		plain, err := backup.DecryptJSONLines(raw, os.Getenv("BACKUP_ENCRYPTION_KEY"))
		if err != nil {
			fmt.Fprintf(os.Stderr, "verify failed: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("verified backup=%s schemaVersion=%s bytes=%d\n", meta.ID, meta.SchemaVersion, len(plain))
	default:
		fmt.Fprintf(os.Stderr, "supported subcommands: list | verify <backupId>\n")
		os.Exit(1)
	}
}
