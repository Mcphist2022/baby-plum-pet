# @local/baby-plum-balance-bridge

独立无 UI 的 DeepSeek Harness（DSH）后台桥接插件：通过 DSH 宿主已有的 `remote.account` 命名空间只读获取余额，经严格白名单脱敏后仅向本机 `http://127.0.0.1:17821/api/v1/quota/deepseek-harness` 静默推送。

- **零 UI 侵入**：不注册任何 `slots`，完全不影响已有 `@local/balance-viewer` 侧边栏组件。
- **零凭据接触**：仅传输 `{ schema: 1, ts, status: "ready", wallets, bonusWallets }`，不读本地凭据文件、不落盘、不刷屏报错。
- **零侵入挂载**：安装脚本写入前自动备份 `package.json`，绝不修改 `cordis.yml` 与其他插件。

## 干跑预览（不修改任何文件）

```powershell
powershell -ExecutionPolicy Bypass -File D:\baby_plum_pet\tools\dsh-balance-bridge\install_to_dsh.ps1 -WhatIf
```

## 一键安装

```powershell
powershell -ExecutionPolicy Bypass -File D:\baby_plum_pet\tools\dsh-balance-bridge\install_to_dsh.ps1
```

安装完成后重启 DeepSeek Harness 即可生效（启动后约 3 秒首次推送，随后每 3 分钟静默刷新，窗口重新可见且距上次成功超过 60 秒时自动补推）。

## 一键无痕卸载

```powershell
powershell -ExecutionPolicy Bypass -File D:\baby_plum_pet\tools\dsh-balance-bridge\install_to_dsh.ps1 -Uninstall
```

## 排查命令

1. 验证糖梅宝宝本地回环接口与 CORS 预检是否在线：

```powershell
curl.exe -i -X OPTIONS -H "Origin: http://127.0.0.1:51234" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: Content-Type" http://127.0.0.1:17821/api/v1/quota/deepseek-harness
```

正常应返回 `HTTP/1.1 204 No Content` 且包含 `Access-Control-Allow-Origin: http://127.0.0.1:51234`。

2. 在 DeepSeek Harness 渲染进程 DevTools Console 查看状态日志（勾选 Verbose / Debug 级别）：
   - 正常推送会记录单行：`[baby-plum-balance-bridge] state -> ok`
   - 桌宠未启动时会静默记录单行：`[baby-plum-balance-bridge] state -> offline (pet loopback unreachable)`
   - 若控制台出现 `Refused to connect to 'http://127.0.0.1:17821/...' because it violates the following Content Security Policy directive: "connect-src ..."`，说明 DSH 客户端 CSP 拦截了跨端口回环请求。
