// Loopback-only verification bridge. The Kasm origin's TLS certificate is verified.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"flag"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"time"
)

func main() {
	origin := flag.String("origin", "https://localhost:18321", "TLS origin")
	ca := flag.String("ca", "", "origin CA PEM")
	listen := flag.String("listen", "127.0.0.1:18324", "loopback listener")
	flag.Parse()
	host, _, e := net.SplitHostPort(*listen)
	if e != nil || !net.ParseIP(host).IsLoopback() {
		log.Fatal("loopback listener required")
	}
	u, e := url.Parse(*origin)
	if e != nil || u.Scheme != "https" || (u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) {
		log.Fatal("loopback TLS origin required")
	}
	pem, e := os.ReadFile(*ca)
	if e != nil {
		log.Fatal(e)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(pem) {
		log.Fatal("invalid origin CA")
	}
	proxy := httputil.NewSingleHostReverseProxy(u)
	proxy.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}, ResponseHeaderTimeout: 10 * time.Second}
	server := &http.Server{Addr: *listen, Handler: proxy, ReadHeaderTimeout: 5 * time.Second}
	time.AfterFunc(4*time.Hour, func() { server.Close() })
	log.Fatal(server.ListenAndServe())
}
