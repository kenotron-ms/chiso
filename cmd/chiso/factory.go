package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/kenotron-ms/chiso/internal/factory"
	"github.com/kenotron-ms/chiso/internal/sessiond"
)

func runFactory(args []string) error {
	if len(args) == 0 || args[0] == "--help" {
		fmt.Println("Usage: chiso factory start --spec contract.json --state /absolute/run-directory")
		fmt.Println("       chiso factory run|resume|status --state /absolute/run-directory")
		fmt.Println("Use --server http://127.0.0.1:PORT for an isolated dev instance.")
		return nil
	}
	action := args[0]
	if action != "start" && action != "run" && action != "resume" && action != "status" {
		return fmt.Errorf("unknown factory action %q", action)
	}
	flags := flag.NewFlagSet("factory "+action, flag.ContinueOnError)
	dir := flags.String("state", "", "absolute durable run directory outside the source repository")
	specPath := flags.String("spec", "", "JSON software contract for start")
	server := flags.String("server", "", "local Chiso endpoint; defaults to installed runtime")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	if flags.NArg() != 0 || *dir == "" {
		return errors.New("factory requires --state and accepts no positional arguments")
	}
	if action == "status" {
		r, err := factory.Read(*dir)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(r)
	}
	token := ""
	if *server == "" {
		var err error
		*server, err = sessiond.ServerURL()
		if err != nil {
			return err
		}
		token, err = sessiond.ServerToken()
		if err != nil {
			return err
		}
	}
	if action == "start" {
		if *specPath == "" {
			return errors.New("factory start requires --spec")
		}
		data, err := os.ReadFile(*specPath)
		if err != nil {
			return err
		}
		var spec factory.Spec
		if err := json.Unmarshal(data, &spec); err != nil {
			return err
		}
		if err := factory.Init(*dir, spec, *server); err != nil {
			return err
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return factory.Drive(ctx, *dir, factory.Client{Base: *server, Token: token}, action == "resume", os.Stdout)
}
