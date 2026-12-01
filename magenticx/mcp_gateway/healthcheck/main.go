// Command healthcheck is the container healthcheck of mcp_gateway.
//
// The final image is distroless (no shell, no wget), so the healthcheck is
// this tiny static binary: it opens a TCP connection to Smokescreen's listener
// on 127.0.0.1:4750 and exits 0 when the proxy accepts it, 1 otherwise. It
// never asks the proxy to connect anywhere, so a healthcheck can never be an
// egress attempt.
package main

import (
	"net"
	"os"
	"time"
)

func main() {
	conn, err := net.DialTimeout("tcp", "127.0.0.1:4750", 3*time.Second)
	if err != nil {
		os.Exit(1)
	}
	_ = conn.Close()
}
