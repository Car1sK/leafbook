# 安全反馈 · Security

## 私下报告

请通过本仓库（`Car1sK/leafbook`）的 **Security → Advisories → Report a vulnerability** 私下提交漏洞。若入口暂未开放，可在 **Issues → New issue → Blank issue** 仅以「需要私密联系渠道」为题，正文只请求私下联系方式，收到回复前不要在公开处贴出细节或复现材料。

提交时请附受影响版本、操作系统、最短复现步骤、预期行为与影响，使用虚构文档和测试账号替代真实材料。切勿发送真实 API Key、授权回调地址、代理凭据、原始日志、个人书库、单书备份或未脱敏截图。

当前优先响应最新源码版本的报告。LeafBook 服务端仅供本机使用，请保持回环地址监听，切勿直接暴露到公网。连接在线模型或搜索服务前，请自行确认资料是否允许外发给该服务。

可选的 ChatGPT 登录组件单独分发，请仅从设置指向的官方链接获取与当前版本匹配的原始文件。组件本身的安全问题请向[组件仓库](https://github.com/Car1sK/sign-in-chatgpt-leafbook)维护者私下反馈。切勿在 LeafBook 中输入 GitHub 令牌。

## Private reporting

Please report vulnerabilities privately via **Security → Advisories → Report a vulnerability** in `Car1sK/leafbook`. If that option is unavailable, open a blank issue titled “Private contact requested” asking only for a private contact channel, and withhold reproduction details until a private channel is established. Never disclose vulnerabilities in public issues, discussions, or pull requests.

Include the affected version, operating system, minimal reproduction steps, expected behavior, and impact. Use synthetic documents and test accounts; exclude keys, OAuth callback URLs, proxy credentials, raw logs, personal libraries, book backups, and identifying screenshots.

Reports against the latest source revision receive priority. Keep the local server bound to loopback and never expose it directly to the public internet. Review what material may be shared before connecting any remote model or search provider.

The optional ChatGPT sign-in component is distributed separately. Only download the version-matched raw file from the link provided in settings, and report component issues privately to the [component repository](https://github.com/Car1sK/sign-in-chatgpt-leafbook) maintainers. Never enter a GitHub token in LeafBook.
