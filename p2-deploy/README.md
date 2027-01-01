# P2 · 部署自举 —— 安装器 v0

> 上级：`../README.md`
> 构建：`bash build-installer.sh` → `dist/PPA-Setup-0.1.0.exe`

## 一、职责

机器地面：安装器、依赖、自启、装不上的失败态。运行时契约字段：
`bin_path`（TS 主程序）· `py_path`（Python 子进程，可选件）· `config_dir` · `log_dir` · `uninstall_manifest`。

## 二、v0 的形态与硬约束

| 约束 | 落地 |
|:--|:--|
| **依赖环境要稳** | node_modules 全量随包 + 随包 `node.exe` + Python 侧打成独立 exe ⇒ **目标机不需要 Node / npm / Python / 联网** |
| **拉起后只要输个 API** | 首次启动 `setup-key.mjs` 掩码输入 → 写 `%LOCALAPPDATA%\PPA\config.json`，`icacls` 只授权当前用户；**不进注册表、不进仓库、不进 argv**。输入校验：必须 `sk-` 开头且 ≥20 位，不合格重问（最多 3 次）且**不落盘**；空回车若已有 key 则保留原值 |
| **注册表写干净** | `PrivilegesRequired=lowest` ⇒ 只写 **一条** `HKCU\...\Uninstall\{AppId}_is1`；无 HKLM、无服务、无 PATH 改动；`AppId` 固定 ⇒ 升级不产生第二份卸载项 |
| **零基础可用** | 桌面 + 开始菜单快捷方式指向 `ppa-launch.cmd`；启动后是**中文菜单**：`[1] 跑示例出图 / [2] 填换 key / [3] 只自检 / [4] 打开产物夹 / [0] 退出`。`chcp 65001` 固定 UTF-8，避免 GBK 控制台乱码 |

## 三、装配布局（= 安装后的 `{app}` 目录）

```
{app}\
  node.exe                     随包 Node 运行时（目标机零安装）
  p1\ p1-host.mjs cordis.yml   运行本体（与仓库同构，dispatch 的 runtimeDir 推导不变）
  node_modules\                全量依赖（461 MB 级）
  tasks\in\ tasks\inbox\       材料与任务文件（tasks\out 与 receipts 留空，装机后产生）
  launcher\                    setup-key.mjs / read-key.mjs
  ppa-launch.cmd               双击入口：向导 → 读 key → 自检（dry-run，不花 token）
  tools\pyrender\render-chart\ PyInstaller 产物（含 matplotlib + CJK 字体，无需系统 Python）
```

## 四、构建

```bash
# 前置：先把 Python 侧打成 exe（在 runtime 目录执行）
#   python -m PyInstaller --noconfirm --onedir --name render-chart \
#     --hidden-import matplotlib.backends.backend_svg \
#     --hidden-import matplotlib.backends.backend_agg \
#     --collect-data matplotlib tools/render-chart.py
#   （缺 backend_svg 会在 savefig 时 ModuleNotFoundError，2026-11-19 实测过一次）
PYRENDER_DIR=<dist/render-chart> \
NODE_EXE='C:/Program Files/nodejs/node.exe' \
ISCC=iscc \
bash build-installer.sh
```

- **ISCC 便携化**：`innosetup-6.7.3.exe /PORTABLE=1 /VERYSILENT /DIR=<dir>` —— 不安装、不写注册表（本机已实证 HKCU/HKLM 卸载项均无 inno 痕迹）。
- **staging 剔除运行数据**：`receipts/` 与 `tasks/out/` 不进包（那些是目标机上产生的）。

## 五、注册表契约（可核）

| 阶段 | 期望 |
|:--|:--|
| 装前 | 无 `{AppId}_is1` 键 |
| 装后 | **只有** `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{7C4B2E51-…}_is1`；HKLM 无任何新增 |
| 卸后 | 该键消失；`%LOCALAPPDATA%\PPA\app` 目录消失；`%LOCALAPPDATA%\PPA\config.json` **保留**（用户数据，故意不删） |

## 六、已知限制（v0 明确不做）

- 无自启、无服务、无文件关联 —— W2 判据只要求「双击装完能启动」。
- 无代码签名 ⇒ SmartScreen 会提示「未知发布者」，需点「仍要运行」（正式版再做签名）。
- 快捷方式指向 `.cmd`，会弹一个控制台窗口（v0 接受；正式版换 GUI shell）。
- 卸载只清 `{app}` 与那条注册表键，**不删** `%LOCALAPPDATA%\PPA\config.json`（key 是用户资产）。
- 包体 250–300 MB 量级（LZMA2 max），这是「依赖全量随包」的直接代价。
