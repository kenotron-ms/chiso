completed := 0
	pauseFile := os.Getenv("REPLAY_OUTPUT") + "/pause-jpeg"
	for ctx.Err() == nil {
		if _, err := os.Stat(pauseFile); err == nil {
			// Reached only between fully decoded and published snapshots.
			log.Printf("replay JPEG paused %s completed=%d", id, completed)
			for {
				select {
				case <-ctx.Done():
					return
				case <-time.After(100 * time.Millisecond):
				}
				if _, err := os.Stat(pauseFile); os.IsNotExist(err) {
					break
				} else if err != nil {
					log.Printf("replay JPEG gate: %v", err)
					return
				}
			}
		}
