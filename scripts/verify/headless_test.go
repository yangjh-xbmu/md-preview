package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestHeadlessLaunchEnvironment(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node unavailable")
	}
	src, err := os.ReadFile("../../frontend/tests/headless.mjs")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	pkg := filepath.Join(dir, "node_modules", "playwright-core")
	if err := os.MkdirAll(pkg, 0755); err != nil {
		t.Fatal(err)
	}
	// Observe import and launch without ever starting a browser or contacting Selenium.
	const probe = `
const debug = process.env.PWDEBUG ?? process.env.npm_config_pwdebug ?? process.env.npm_package_config_pwdebug;
exports.chromium = { launch({headless}) {
  console.log(debug, headless, Boolean(process.env.SELENIUM_REMOTE_URL));
  process.exit(0);
}};
`
	for path, data := range map[string][]byte{
		filepath.Join(dir, "headless.mjs"): src,
		filepath.Join(pkg, "index.js"):     []byte(probe),
	} {
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"npm_config_pwdebug", "npm_package_config_pwdebug"} {
		t.Run(key, func(t *testing.T) {
			cmd := exec.Command("node", "headless.mjs")
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "PWDEBUG=1", key+"=1", "SELENIUM_REMOTE_URL=http://remote.invalid")
			out, err := cmd.CombinedOutput()
			if err != nil || strings.TrimSpace(string(out)) != "0 true false" {
				t.Fatalf("want debug=0 headless=true remote=false, got %s (%v)", out, err)
			}
		})
	}
}
