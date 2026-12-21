package main

import (
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"reflect"
	"testing"
)

func TestUpdateSystemProxyRedirect(t *testing.T) {
	a, checks, downloads := signedServer(t, []byte("signed payload"))
	origin, err := url.Parse(a.releaseAPIURL)
	if err != nil {
		t.Fatal(err)
	}
	origin.Path = ""
	forward := httputil.NewSingleHostReverseProxy(origin)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !r.URL.IsAbs() {
			t.Error("expected proxy request")
		}
		if r.URL.Host == "manifest.invalid" && r.URL.Path != "/manifest.json" {
			http.Redirect(w, r, "http://assets.invalid/package", http.StatusFound)
			return
		}
		forward.ServeHTTP(w, r)
	}))
	defer proxy.Close()
	var hosts []string
	a.updateHTTPClient = newUpdateHTTPClient(func(u *url.URL) (string, bool) {
		hosts = append(hosts, u.Host)
		return proxy.URL, true
	})
	a.releaseAPIURL = "http://manifest.invalid/manifest.json"
	if s := a.CheckForUpdates(true); s.State != updateStateReady {
		t.Fatalf("%+v", s)
	}
	if checks.Load() != 1 || downloads.Load() != 1 || !reflect.DeepEqual(hosts, []string{"manifest.invalid", "manifest.invalid", "assets.invalid"}) {
		t.Fatal(hosts, checks.Load(), downloads.Load())
	}
}

func TestUpdateProxyBypass(t *testing.T) {
	c := newUpdateHTTPClient(func(u *url.URL) (string, bool) {
		if u.Host == "excluded.invalid" {
			return "", true
		}
		return "socks5://localhost:10808", true
	})
	resolve := c.Transport.(*http.Transport).Proxy
	for _, host := range []string{"localhost", "127.0.0.1", "[::1]", "excluded.invalid", "github.com"} {
		r, _ := http.NewRequest("GET", "https://"+host, nil)
		p, e := resolve(r)
		if e != nil || (host == "github.com") != (p != nil) {
			t.Fatalf("%s %v %v", host, p, e)
		}
	}
}

func TestUpdateProxyEnvironmentFallback(t *testing.T) {
	client := newUpdateHTTPClient(func(*url.URL) (string, bool) { return "", false })
	req, _ := http.NewRequest("GET", "https://github.com/", nil)
	got, err := client.Transport.(*http.Transport).Proxy(req)
	want, wantErr := http.ProxyFromEnvironment(req)
	if !reflect.DeepEqual(got, want) || (err != nil) != (wantErr != nil) {
		t.Fatal("missing system settings must preserve environment proxy routing")
	}
}

func TestWindowsUpdateProxyRules(t *testing.T) {
	const settings = "http=local:80;https=local:8080;socks=local:1080"
	for _, tt := range []struct{ server, host, want string }{
		{settings, "github.com", "http://local:8080"},
		{settings, "test.internal", ""},
		{settings, "intranet", ""},
		{"local:8888", "github.com", "http://local:8888"},
		{"socks=local:1080", "github.com", "socks5://local:1080"},
		{"http=local:80", "github.com", ""},
	} {
		u := &url.URL{Scheme: "https", Host: tt.host}
		got, _ := windowsProxyRoute(u, tt.server, "*.internal;<local>")
		if got != tt.want {
			t.Errorf("%v got %q", tt, got)
		}
	}
}
