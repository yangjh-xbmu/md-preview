package main

import (
	"encoding/json"
	"runtime"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type commandState struct {
	Enabled bool `json:"enabled"`
	Checked bool `json:"checked"`
}
type menuItems map[string]*application.MenuItem

func (items menuItems) apply(states map[string]commandState) {
	for name, state := range states {
		if item := items[name]; item != nil {
			if item.Enabled() != state.Enabled {
				item.SetEnabled(state.Enabled)
			}
			if item.Checked() != state.Checked {
				item.SetChecked(state.Checked)
			}
		}
	}
}

func buildMenu(platform string, review bool, send func(string)) (*application.Menu, menuItems) {
	root := application.NewMenu()
	items := menuItems{}
	bind := func(id string, item *application.MenuItem) {
		items[id] = item.SetEnabled(false).OnClick(func(*application.Context) { send(id) })
	}
	if platform == "darwin" {
		root.AddRole(application.AppMenu)
	}
	file := root.AddSubmenu("文件")
	bind("打开", file.Add("打开…").SetAccelerator("CmdOrCtrl+o"))
	bind("导出", file.Add("导出 HTML…").SetAccelerator("CmdOrCtrl+s"))
	bind("打印", file.Add("打印或导出 PDF…").SetAccelerator("CmdOrCtrl+p"))
	if platform == "windows" || platform == "linux" {
		file.AddSeparator()
		file.AddRole(application.Quit)
	} else if platform == "darwin" {
		addEditMenu(root)
	}
	view := root.AddSubmenu("显示")
	bind("目录", view.AddCheckbox("目录", false).SetAccelerator("CmdOrCtrl+t"))
	bind("全屏", view.Add("切换全屏"))
	themes := view.AddSubmenu("主题")
	for _, name := range []string{"Light", "Dark", "Sepia"} {
		bind(name, themes.AddRadio(name, false))
	}
	nav := root.AddSubmenu("导航")
	for _, name := range []string{"后退", "前进"} {
		bind(name, nav.Add(name))
	}
	if review {
		m := root.AddSubmenu("审阅")
		for _, name := range []string{"阅读", "修订", "对照"} {
			bind(name, m.AddRadio(name, false))
		}
		m.AddSeparator()
		for _, name := range []string{"排版", "源码"} {
			bind(name, m.AddRadio(name, false))
		}
		m.AddSeparator()
		for _, name := range []string{"上一处", "下一处", "查看最新变化", "标记已阅"} {
			bind(name, m.Add(name))
		}
		m.AddSeparator()
		bind("清除基线", m.Add("清除本机基线…"))
	}
	updates := root.AddSubmenu("更新")
	bind("自动更新", updates.AddCheckbox("自动检查更新", false))
	bind("检查更新", updates.Add("检查更新"))
	bind("重启安装", updates.Add("重启并安装"))
	return root, items
}

func addEditMenu(root *application.Menu) {
	edit := root.AddSubmenu("编辑")
	edit.AddRole(application.Copy).FindByRole(application.Copy).SetLabel("复制")
	edit.AddRole(application.SelectAll).FindByRole(application.SelectAll).SetLabel("全选")
}

func (a *App) installMenu() {
	menu, items := buildMenu(runtime.GOOS, a.cfg.Review, func(id string) { a.desktop.Event.Emit("menu-command", id) })
	if runtime.GOOS == "darwin" {
		a.desktop.Menu.Set(menu)
	} else {
		a.window.SetMenu(menu)
	}
	// Wails dispatches events concurrently. Apply only the newest view of each command group.
	latest := map[string]int64{}
	a.desktop.Event.On("menu-state", func(e *application.CustomEvent) {
		raw, ok := e.Data.(string)
		var update struct {
			Group    string
			Revision int64
			Items    map[string]commandState
		}
		if !ok || json.Unmarshal([]byte(raw), &update) != nil {
			return
		}
		application.InvokeAsync(func() {
			if update.Revision > latest[update.Group] {
				latest[update.Group] = update.Revision
				items.apply(update.Items)
			}
		})
	})
}
