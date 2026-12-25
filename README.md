# Model Recommender（模型选择推荐双端插件）

一套同时适配 **Antigravity** 与 **Codex** 的模型路由推荐插件（内置 **MCP App 交互面板 + Skill 推荐规范 + 轻量联动规则**）。

## 核心特性

- **按模型家族折叠勾选**：预置 2026 年底最新 9 大主流家族（OpenAI GPT-6、Google Gemini 4、Anthropic Claude 5、DeepSeek V4.1-Flash/V4、Tencent 腾讯混元 Hy4/Hy4.1、Qwen4、Zhipu GLM-5.4、Moonshot Kimi K3、xAI Grok 4.7），支持点击左侧小三角 `▶ / ▼` 展开/收起并**持久化记忆折叠状态**（没有某个厂商直接收起隐藏）。
- **二级系列清晰不重复**：按系列（如 OpenAI Astra/Sol/Terra/Luna、Gemini 4 旗舰/高速执行、Claude 5 Opus/Sonnet/Haiku）归类，已勾选模型旁可按需点选**使用入口/平台标签**（`Antigravity`、`Codex`、`Workbuddy`、`官方 API`、`Web 网页`、`第三方中转`、`本地部署`）。
- **可选推理强度区分**：顶部一键开关「推荐时区分推理强度」；支持 `Low / Medium / High / xHigh / Max / Ultra / Persistent` 细选（不细选默认全档位可用），关闭后推荐结果只精确到入口与型号。
- **支持“语音 / 问 AI 自动帮选”与“其他自定义”一体化输入**：不清楚具体型号时，可直接在面板里点击**语音输入**或打字问 AI（如“我用的是 Codex 软件里的模型，不知道怎么选”），也可直接在 Codex / Antigravity 对话中让 AI 调用 `apply_model_selections` 自动识别并勾选；在受限沙箱 iframe 无法调麦克风时支持一键切到本地浏览器页语音输入或使用 `Win + H` 系统听写。
- **支持“其他 / 自定义模型”**：点击「+ 手动填其他」或任意家族旁的 `+ 添加`，填入名称与分组即可即时加入（可选填推理档位、擅长标签与备注）。
- **双端共享配置**：Antigravity 与 Codex 共读写本机 `~/.model-recommender/user-models.json`，任意一端修改立即双端同步，且**永不提交到 Git 仓库**。
- **双通道界面**：同一份单文件 HTML 在 Antigravity 内通过 MCP App（`ui://`）原生渲染（支持侧边栏 `+` 菜单、左侧全局栏与对话内嵌）；在 Codex 端支持自动拉起临时本机 `127.0.0.1` 页面在系统默认浏览器打开，空闲自动退出。
- **推荐底线（铁律）**：支持主动触发与搭配任务拆解按阶段出表推荐单模型/多模型协作；**绝不给任何任务只推荐未拥有的外部模型**，显著更优的外部模型仅在必要时放表格底部作为可选参考提示。

## 本地一键部署（Windows PowerShell）

```powershell
npm install
powershell -ExecutionPolicy Bypass -File .\scripts\install-local.ps1
```

部署脚本会自动构建 `ui/dist/settings.html` 并同步到：
- **Antigravity**：`%USERPROFILE%\.gemini\config\plugins\model-recommender`
- **Codex 本地市场**：`%USERPROFILE%\.codex\local-marketplaces\local-model-recommender`

## 本地自动化验证

```powershell
npm test
```

## 更新模型目录

预置模型清单独立存放在 [`catalog/models.json`](./catalog/models.json)，新增新型号时只需更新该 JSON 并重新执行 `scripts/install-local.ps1`，或在配置面板中直接点击「+ 其他 / 自定义模型」即时添加。
