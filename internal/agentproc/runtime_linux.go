package agentproc

import (
	"errors"
	"os"
	"strconv"
	"strings"
)

func runtimeEnvironment(pid int) ([]byte, error) {
	return os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
}
func runtimeBirth(pid int) (string, error) {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return "", err
	}
	end := strings.LastIndex(string(data), ") ")
	if end < 0 {
		return "", errors.New("invalid runtime process identity")
	}
	fields := strings.Fields(string(data)[end+2:])
	if len(fields) < 20 {
		return "", errors.New("incomplete runtime process identity")
	}
	return fields[19], nil
}
