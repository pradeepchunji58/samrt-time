package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"smart-attendance/internal/platform/migrationio"
)

var exportableCollections = []string{
	"companies",
	"users",
	"worksites",
	"employees",
	"invitations",
	"onboarding_submissions",
	"scheduling_policies",
	"shift_templates",
	"shift_assignments",
	"holidays",
	"ramadan_schedules",
	"shift_swaps",
	"attendance_records",
	"raw_punch_events",
	"attendance_daily_summaries",
	"payroll_month_locks",
	"attendance_leaves",
	"geofence_zones",
	"geofence_assignments",
	"monitoring_presences",
	"audit_logs",
	"hello_greetings",
}

func main() {
	mode := flag.String("mode", "export", "export or import")
	uri := flag.String("mongo-uri", os.Getenv("MONGODB_URI"), "MongoDB connection URI")
	dbName := flag.String("mongo-db", envAny("smart_attendance", "DB_NAME", "MONGODB_DB"), "MongoDB database name")
	companyID := flag.String("company-id", "", "Optional companyId filter for tenant-scoped export/import")
	filePath := flag.String("file", "backup.jsonl", "JSON Lines file path")
	flag.Parse()

	if *uri == "" {
		fmt.Fprintln(os.Stderr, "error: --mongo-uri or MONGODB_URI is required")
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(*uri))
	if err != nil {
		fmt.Fprintf(os.Stderr, "connect error: %v\n", err)
		os.Exit(1)
	}
	defer func() { _ = client.Disconnect(context.Background()) }()
	db := client.Database(*dbName)

	switch *mode {
	case "export":
		if err := runExport(ctx, db, *companyID, *filePath); err != nil {
			fmt.Fprintf(os.Stderr, "export failed: %v\n", err)
			os.Exit(1)
		}
	case "import":
		if err := runImport(ctx, db, *companyID, *filePath); err != nil {
			fmt.Fprintf(os.Stderr, "import failed: %v\n", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintf(os.Stderr, "unsupported mode %q\n", *mode)
		os.Exit(1)
	}
}

func runExport(ctx context.Context, db *mongo.Database, companyID, outPath string) error {
	var records []migrationio.Record
	for _, colName := range exportableCollections {
		filter := bson.M{}
		if companyID != "" {
			if colName == "companies" {
				filter["_id"] = companyID
			} else {
				filter["companyId"] = companyID
			}
		}
		cur, err := db.Collection(colName).Find(ctx, filter)
		if err != nil {
			return err
		}
		for cur.Next(ctx) {
			var doc bson.M
			if err := cur.Decode(&doc); err != nil {
				_ = cur.Close(ctx)
				return err
			}
			idStr, _ := doc["_id"].(string)
			cidStr, _ := doc["companyId"].(string)
			if colName == "companies" {
				cidStr = idStr
			}
			extJSON, err := bson.MarshalExtJSON(doc, false, false)
			if err != nil {
				_ = cur.Close(ctx)
				return err
			}
			records = append(records, migrationio.Record{
				Collection: colName,
				CompanyID:  cidStr,
				ID:         idStr,
				Data:       extJSON,
			})
		}
		_ = cur.Close(ctx)
	}

	f, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := migrationio.WriteJSONL(f, records); err != nil {
		return err
	}
	fmt.Printf("Exported %d records to %s\n", len(records), outPath)
	return nil
}

func runImport(ctx context.Context, db *mongo.Database, companyID, inPath string) error {
	f, err := os.Open(inPath)
	if err != nil {
		return err
	}
	defer f.Close()

	n, err := migrationio.ReadJSONL(f, companyID, func(rec migrationio.Record) error {
		var doc bson.M
		if err := bson.UnmarshalExtJSON(rec.Data, false, &doc); err != nil {
			return err
		}
		_, err := db.Collection(rec.Collection).ReplaceOne(ctx, bson.M{"_id": rec.ID}, doc, options.Replace().SetUpsert(true))
		return err
	})
	if err != nil {
		return err
	}
	fmt.Printf("Imported %d records from %s\n", n, inPath)
	return nil
}

func envAny(fallback string, keys ...string) string {
	for _, key := range keys {
		if v := os.Getenv(key); v != "" {
			return v
		}
	}
	return fallback
}
