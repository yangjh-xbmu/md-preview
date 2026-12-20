package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func themePNG(t *testing.T, label string) []byte {
	t.Helper()
	colors := map[string]color.RGBA{"Light": {255, 255, 255, 255}, "Dark": {13, 17, 23, 255}, "Sepia": {247, 239, 221, 255}}
	img := image.NewRGBA(image.Rect(0, 0, 4, 3))
	draw.Draw(img, img.Bounds(), image.NewUniform(colors[label]), image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestStaleThemePixels(t *testing.T) {
	path := filepath.Join(t.TempDir(), "theme-Dark.png")
	if err := os.WriteFile(path, themePNG(t, "Light"), 0600); err != nil {
		t.Fatal(err)
	}
	s := snapshot{Valid: true, Width: 4, Height: 3}
	if s.checkImage(path) == nil {
		t.Fatal("accepted unchanged light page for Dark")
	}
}

func TestThemeSelection(t *testing.T) {
	for _, tc := range []struct {
		name, light, dark, sepia string
		want                     string
	}{
		{"light", "1", "0", "0", "Light"},
		{"dark", "0", "1", "0", "Dark"},
		{"sepia", "0", "0", "1", "Sepia"},
		{"missing state", "", "1", "0", ""},
		{"none", "0", "0", "0", ""},
		{"multiple", "1", "1", "0", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := snapshot{Elements: []element{
				{Role: "AXMenuItem", Label: "Light", Value: tc.light},
				{Role: "AXMenuItem", Label: "Dark", Value: tc.dark},
				{Role: "AXMenuItem", Label: "Sepia", Value: tc.sepia},
				{Role: "AXMenuItem", Label: "Auto Updates On", Value: "1"},
			}}
			if got := s.selectedTheme(); got != tc.want {
				t.Fatalf("selected theme %q, want %q", got, tc.want)
			}
		})
	}
}

// testdata contains reduced CUA responses from a real Wiki-Demo → README run.
// Identifiers and image sizes are normalized. The click alone was unverifiable.
func TestEvidence(t *testing.T) {
	var screenshot bytes.Buffer
	if err := png.Encode(&screenshot, image.NewRGBA(image.Rect(0, 0, 4, 3))); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, file, from, to string }{
		{"complete", "", "", ""},
		{"missing screenshot", "after.png", "", ""},
		{"missing action", "click.json", "", ""},
		{"coordinate fallback", "click.json", "accessibility", "mouse"},
		{"wrong role", "before.json", "AXLink", "AXStaticText"},
		{"partial title", "after.json", "md-preview", "md-preview-old"},
		{"other window", "after.json", `"window_id": 2`, `"window_id": 3`},
		{"stale document", "after.json", "README.md", "Wiki-Demo.md"},
		{"bad frame", "before.json", "true", "false"},
		{"corrupt capture", "after.png", "PNG", "BAD"},
		{"missing theme", "theme-Light.json", "", ""},
		{"corrupt theme", "theme-Dark.png", "PNG", "BAD"},
		{"theme window", "theme-Sepia.json", `"window_id":2`, `"window_id":3`},
		{"unselected theme", "theme-Dark.json", `"value":"1"`, `"value":"0"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.CopyFS(dir, os.DirFS("testdata")); err != nil {
				t.Fatal(err)
			}
			files := []string{"before.png", "after.png"}
			var base snapshot
			data, err := os.ReadFile(filepath.Join(dir, "before.json"))
			if err != nil {
				t.Fatal(err)
			}
			if err = json.Unmarshal(data, &base); err != nil {
				t.Fatal(err)
			}
			for _, selected := range themes {
				s := base
				for _, label := range themes {
					value := "0"
					if label == selected {
						value = "1"
					}
					s.Elements = append(s.Elements, element{Role: "AXMenuItem", Label: label, Value: value})
				}
				raw, err := json.Marshal(s)
				if err != nil {
					t.Fatal(err)
				}
				if err = os.WriteFile(filepath.Join(dir, "theme-"+selected+".json"), raw, 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dir, "theme-"+selected+".png"), themePNG(t, selected), 0600); err != nil {
					t.Fatal(err)
				}
			}
			for _, file := range files {
				if err := os.WriteFile(filepath.Join(dir, file), screenshot.Bytes(), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if tc.file != "" {
				path := filepath.Join(dir, tc.file)
				if tc.from == "" {
					if err := os.Remove(path); err != nil {
						t.Fatal(err)
					}
				} else {
					data, err := os.ReadFile(path)
					if err != nil {
						t.Fatal(err)
					}
					changed := bytes.ReplaceAll(data, []byte(tc.from), []byte(tc.to))
					if bytes.Equal(data, changed) {
						t.Fatal("fixture was not changed")
					}
					if err := os.WriteFile(path, changed, 0600); err != nil {
						t.Fatal(err)
					}
				}
			}
			err = checkEvidence(dir)
			if (err == nil) != (tc.file == "") {
				t.Fatalf("unexpected evidence verdict: %v", err)
			}
		})
	}
}
