package main

import (
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
)

// A configured but empty route is an explicit system bypass.
type updateProxyResolver func(*url.URL) (address string, configured bool)

func newUpdateHTTPClient(resolve updateProxyResolver) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = func(req *http.Request) (*url.URL, error) {
		host := req.URL.Hostname()
		if strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback() {
			return nil, nil
		}
		address, configured := resolve(req.URL)
		if !configured {
			return http.ProxyFromEnvironment(req)
		}
		if address == "" {
			return nil, nil
		}
		return url.Parse(address)
	}
	return &http.Client{Transport: transport}
}

// Windows stores either one proxy or a semicolon-separated per-protocol list.
func windowsProxyRoute(target *url.URL, server, bypass string) (string, bool) {
	host := strings.ToLower(target.Hostname())
	for _, rule := range strings.Split(strings.ToLower(bypass), ";") {
		rule = strings.TrimSpace(rule)
		match, _ := path.Match(rule, host)
		if match || rule == "<local>" && !strings.Contains(host, ".") && net.ParseIP(host) == nil {
			return "", true
		}
	}
	var socks string
	for _, entry := range strings.Split(server, ";") {
		scheme, address, scoped := strings.Cut(strings.TrimSpace(entry), "=")
		if !scoped {
			address = scheme
			scheme = target.Scheme
		}
		address = strings.TrimSpace(address)
		if address == "" {
			continue
		}
		scheme = strings.ToLower(strings.TrimSpace(scheme))
		if scheme == "socks" {
			socks = strings.TrimPrefix(address, "socks://")
			continue
		}
		if scheme == target.Scheme {
			if !strings.Contains(address, "://") {
				address = "http://" + address
			}
			return address, true
		}
	}
	if socks != "" {
		return "socks5://" + strings.TrimPrefix(socks, "socks5://"), true
	}
	return "", false
}
