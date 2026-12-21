package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const lectureName = "课堂讲义.md"
const lectureA = `# 生成式人工智能与新闻生产

## 一、研究背景

从选题策划到稿件核查，生成式人工智能正逐步进入新闻编辑室。工具缩短了初稿写作时间，也让编辑重新思考哪些判断必须由人完成。

## 二、研究方法

样本为 120 人。

研究覆盖报社、广播电视台和数字媒体。

采用问卷调查。

## 三、主要发现

每周使用 3 次。

| 采编环节 | 主要用途 | 人工复核 |
| --- | --- | --- |
| 资料整理 | 提取线索 | 溯源 |
| 稿件撰写 | 整理结构 | 校对 |
| 事实核查 | 交叉比对 | 数据原件 |
`

// Each step describes an action and the independent observations required
// after it. The same assertions run against archived and live responses.
type reviewStep struct {
	name, action, doc, base, button string
	text                            []string
}

func reviewSteps() []reviewStep {
	a := lectureA
	one := strings.Replace(a, "120", "150", 1)
	two := strings.Replace(one, "问卷调查", "深度访谈", 1)
	b := strings.Replace(two, "3 次", "5 次", 1)
	c := strings.Replace(b, "150", "152", 1)
	d := strings.Replace(c, "152", "155", 1)
	const mark = "标记已阅"
	const first = "第 1 处，共 3 处"
	const second = "第 2 处，共 3 处"
	const single = "第 1 处，共 1 处"
	return []reviewStep{
		{"initial", "start", a, a, "暂无变更", []string{"样本为 120 人。"}},
		{"save1", "save", one, a, "1 处变更", []string{"样本为 150 人。"}},
		{"save2", "save", one + "\n临时段落。\n", a, "2 处变更", []string{"临时段落。"}},
		{"save3", "save", one, a, "1 处变更", []string{"样本为 150 人。"}},
		{"save4", "save", two, a, "2 处变更", []string{"采用深度访谈。"}},
		{"reading", "save", b, a, "3 处变更", []string{"每周使用 5 次。"}},
		{"inline", "修订", b, a, mark, []string{first, "120", "150"}},
		{"next", "key:j", b, a, mark, []string{second, "问卷调查", "深度访谈"}},
		{"previous", "key:k", b, a, mark, []string{first}},
		{"second", "下一处", b, a, mark, []string{second}},
		{"split", "对照", b, a, mark, []string{second, "上次已阅", "当前版本", "问卷调查", "深度访谈"}},
		{"narrow", "resize", b, a, mark, []string{second, "上次已阅", "当前版本"}},
		{"source", "源码", b, a, mark, []string{second, "上次已阅", "采用问卷调查。", "采用深度访谈。"}},
		{"layout", "排版", b, a, mark, []string{second, "上次已阅", "当前版本", "问卷调查", "深度访谈"}},
		{"frozen", "save", c, a, mark, []string{second, "有新版本", "展示版本", "120", "150"}},
		{"return", "修订", c, a, mark, []string{second, "有新版本", "120", "150"}},
		{"pending", mark, c, b, "1 处变更", []string{"样本为 152 人。"}},
		{"restart", "start", c, b, "1 处变更", []string{"样本为 152 人。"}},
		{"restored", "修订", c, b, mark, []string{single, "150", "152"}},
		{"exit", "key:escape", c, b, "1 处变更", nil},
		{"again", "修订", c, b, mark, []string{single}},
		{"newer", "save", d, b, "查看最新变化", []string{single, "有新版本", "150", "152"}},
		{"latest", "查看最新变化", d, b, mark, []string{single, "150", "155"}},
		{"marked", mark, d, d, "暂无变更", []string{"样本为 155 人。"}},
		{"prompt", "清除基线", d, d, "确认清除", nil},
		{"cancel", "取消", d, d, "清除基线", nil},
		{"prompt-again", "清除基线", d, d, "确认清除", nil},
		{"cleared", "确认清除", d, "", "基线已清除", nil},
		{"fresh", "start", d, d, "暂无变更", []string{"样本为 155 人。"}},
	}
}

func (s snapshot) button(label string) string {
	for _, role := range []string{"AXButton", "AXCheckBox", "AXToggleButton"} {
		if t := s.token(role, label); t != "" {
			return t
		}
	}
	return ""
}

func (step reviewStep) ready(s snapshot) bool {
	if s.PID <= 0 || s.Window <= 0 || strings.SplitN(s.Title, " · ", 2)[0] != lectureName {
		return false
	}
	if step.name == "narrow" && s.Bounds.Width != 800 {
		return false
	}
	if step.name == "cancel" && s.button("确认清除") != "" {
		return false
	}
	if step.name == "save3" && s.token("AXStaticText", "临时段落。") != "" {
		return false
	}
	reviewing := step.button == "标记已阅" || step.button == "查看最新变化"
	if step.button == "确认清除" && s.button(step.button) == "" {
		return false
	}
	if !reviewing {
		if step.button == "暂无变更" || step.button == "确认清除" || step.button == "清除基线" {
			if s.Title != lectureName {
				return false
			}
		} else if s.Title != lectureName+" · "+step.button {
			return false
		}
	}
	if reviewing {
		updating := step.name == "frozen" || step.name == "return" || step.name == "newer"
		title := lectureName + " · " + step.text[0]
		if updating {
			title += " · 有新版本"
		}
		if s.Title != title {
			return false
		}
		split := step.name == "split" || step.name == "narrow" || step.name == "source" || step.name == "layout" || step.name == "frozen"
		if split != (s.token("AXStaticText", "上次已阅") != "") {
			return false
		}
		// WebKit may expose the number alone, within a sentence, or across text nodes.
		var text strings.Builder
		for _, e := range s.Elements {
			if e.Role == "AXStaticText" {
				text.WriteString(strings.TrimSpace(e.Label))
			}
		}
		visible := text.String()
		for _, value := range []string{"120", "150", "152", "155"} {
			if !strings.Contains(visible, value) {
				continue
			}
			switch step.name {
			case "latest":
				if value == "120" || value == "152" {
					return false
				}
			case "restored", "again", "newer":
				if value == "120" || value == "155" {
					return false
				}
			default:
				if value == "152" || value == "155" {
					return false
				}
			}
		}
	}
	for _, want := range step.text {
		found := false
		_, numericErr := strconv.Atoi(want)
		for _, e := range s.Elements {
			if e.Role != "AXStaticText" {
				continue
			}
			label := strings.TrimSpace(e.Label)
			if label == want || (numericErr == nil && label == "样本为 "+want+" 人。") || (strings.HasPrefix(want, "第 ") && strings.HasSuffix(label, " · "+want)) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

type diskState struct {
	Source   string
	Baseline struct {
		Source, Revision string
		Cleared          bool
	}
	Image string
}

func readDisk(dir, file, cfg, name string) error {
	var state diskState
	doc, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	state.Source = string(doc)
	files, err := filepath.Glob(filepath.Join(cfg, "review", "*.json"))
	if err != nil || len(files) != 1 {
		return fmt.Errorf("expected one private baseline, found %d", len(files))
	}
	if err = readJSON(files[0], &state.Baseline); err != nil {
		return err
	}
	state.Image, err = imageHash(filepath.Join(dir, name+".png"))
	if err != nil {
		return err
	}
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, name+"-disk.json"), data, 0600)
}

func imageHash(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(b)), nil
}

func readJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}

func checkReview(dir string) error {
	var prev snapshot
	var last diskState
	for _, step := range reviewSteps() {
		path := filepath.Join(dir, step.name)
		var s snapshot
		if err := readJSON(path+".json", &s); err != nil {
			return err
		}
		if !step.ready(s) {
			return fmt.Errorf("%s: wrong review state", step.name)
		}
		if step.action == "start" {
			if s.PID == prev.PID {
				return fmt.Errorf("%s: process was not restarted", step.name)
			}
		} else if s.PID != prev.PID || s.Window != prev.Window {
			return fmt.Errorf("%s: window changed", step.name)
		}
		if step.name == "reading" {
			for _, theme := range themes {
				base := filepath.Join(dir, "theme-"+theme)
				var menu snapshot
				if err := readJSON(base+".json", &menu); err != nil {
					return err
				}
				if menu.PID != s.PID || menu.Window != s.Window || !step.ready(menu) || menu.selectedTheme() != theme {
					return fmt.Errorf("review theme %s: wrong window, document or selection", theme)
				}
				if err := menu.checkImage(base + ".png"); err != nil {
					return err
				}
			}
		}
		if err := s.checkImage(path + ".png"); err != nil {
			return err
		}
		var state diskState
		if err := readJSON(path+"-disk.json", &state); err != nil {
			return err
		}
		hash, err := imageHash(path + ".png")
		if err != nil || hash != state.Image || (hash == last.Image && step.action != "start") {
			return fmt.Errorf("%s: mismatched or stale screenshot", step.name)
		}
		base := state.Baseline
		if state.Source != step.doc || base.Source != step.base || base.Cleared != (step.base == "") || base.Revision == "" {
			return fmt.Errorf("%s: unexpected source or baseline", step.name)
		}
		if (base.Source == last.Baseline.Source) != (base.Revision == last.Baseline.Revision) {
			return fmt.Errorf("%s: unexpected baseline revision", step.name)
		}
		if err := step.checkAction(path, prev); err != nil {
			return fmt.Errorf("%s: %w", step.name, err)
		}
		prev, last = s, state
	}
	return nil
}

func (step reviewStep) checkAction(path string, prev snapshot) error {
	if step.action == "start" || step.action == "save" {
		return nil
	}
	tool, params, err := step.request(prev)
	if err != nil {
		return err
	}
	return checkNativeAction(path, tool, params)
}

func checkNativeAction(path, tool string, params map[string]any) error {
	var record struct {
		Tool     string
		Request  json.RawMessage
		Response struct {
			Route, Effect string
			Delivery      struct{ Mode string }
		}
	}
	if err := readJSON(path+"-action.json", &record); err != nil {
		return err
	}
	want, err := json.Marshal(params)
	if err != nil || record.Tool != tool || !bytes.Equal(record.Request, want) {
		return errors.New("wrong action or window target")
	}
	result := record.Response
	if result.Effect == "refused" {
		return errors.New("refused action")
	}
	if tool == "set_window_frame" {
		return nil
	}
	if result.Delivery.Mode != "background" {
		return errors.New("background delivery not established")
	}
	if tool == "press_key" && result.Route == "" {
		return errors.New("missing keyboard route")
	}
	if tool == "click" && params["x"] != nil {
		if result.Route != "synthetic_events" {
			return errors.New("expected a coordinate click")
		}
		return nil
	}
	if (tool == "click" || tool == "invoke_menu") != (result.Route == "accessibility") {
		return errors.New("unexpected AX action route")
	}
	return nil
}

func checkDesktop(dir string) error {
	if err := checkEvidence(dir); err != nil {
		return err
	}
	review := filepath.Join(dir, "review")
	if err := checkReview(review); err != nil {
		return err
	}
	if err := checkFocus(review); err != nil {
		return err
	}
	tabs := filepath.Join(dir, "tabs")
	if err := checkTabs(tabs); err != nil {
		return err
	}
	return checkFocus(tabs)
}

func checkFocus(dir string) error {
	data, err := os.ReadFile(filepath.Join(dir, "focus.log"))
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) < 2 {
		return errors.New("incomplete focus log")
	}
	var start int
	for i, line := range lines {
		var event, phase string
		var pid int
		if n, err := fmt.Sscan(line, &event, &phase, &pid); err != nil || n != 3 || pid <= 0 {
			return errors.New("invalid focus observation")
		}
		switch i {
		case 0:
			if event != "begin" || phase != "prepare" {
				return errors.New("missing initial focus")
			}
			start = pid
		case len(lines) - 1:
			if event != "end" || phase != "stop" {
				return errors.New("missing final focus")
			}
			if pid != start || len(lines) > 2 {
				fmt.Println("FOCUS: foreground changed on the isolated desktop. See", filepath.Join(dir, "focus.log"))
			} else {
				fmt.Println("FOCUS: no foreground change observed during", filepath.Base(dir))
			}
		default:
			if event != "activation" {
				return errors.New("unknown focus event")
			}
		}
	}
	return nil
}
