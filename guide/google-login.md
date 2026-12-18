# Google 登录

[简体中文](google-login.md) · [English](google-login.en.md)

管理员为自己的 FlareTune 实例配置一次，成员各自绑定已有的本站账号。登录直接在本站和 Google 之间完成。成员不用创建云项目，原来的密码仍然能用。

**只想用 YouTube Music？** 请看 [YouTube Music 的连接状态](administration.md#外部音源)。Google 登录只验证身份，无需启用 YouTube Data API，也不需要歌单权限。

## 1. 先从 FlareTune 复制回调地址

用管理员账号打开 Web 的「设置 → 站点管理 → 系统设置 → Google 登录 → 修改配置」。首次打开会带入当前站点地址。实例有多个入口时，选成员平时登录的那一个。

| 填写位置 | 示例 |
| --- | --- |
| FlareTune 的「回调来源」 | `https://music.example.com` |
| Google 的「已获授权的重定向 URI」 | `https://music.example.com/auth/google/callback` |

把示例域名换成自己的域名。本站只填协议、主机和必要的端口，末尾不加斜杠或路径。**复制弹窗底部生成的完整地址**，留着第 3 步使用。登录和绑定共用这条回调。

![FlareTune 的回调来源只填站点地址，下方自动补上 /auth/google/callback](images/google-login-origin-zh.jpg)

## 2. 创建项目并设置受众

1. 打开 [Google Cloud 新建项目](https://console.cloud.google.com/projectcreate)，用容易辨认的名称创建项目。个人 Google 账号可以选择「无组织」。已有专用项目时直接选中它。
2. 打开 [Google Auth Platform 概览](https://console.cloud.google.com/auth/overview)，核对顶部项目名，首次配置点击「开始」。填入成员能认出的应用名称和**用户支持邮箱**。该邮箱会显示给成员。

![Google 应用信息页上的应用名称和用户支持邮箱，示例未填写真实邮箱](images/google-cloud-brand-zh.jpg)

3. 邀请家人朋友时，受众选 **外部（External）**。「内部」面向受限的 Workspace 或 Cloud Identity 组织。只有始终由创建者一个人使用时，才考虑 [Personal 快速配置](https://support.google.com/cloud/answer/15544987?hl=zh-CN)。Personal 无法直接改为多人使用。
4. 填写接收项目通知的联系邮箱。阅读 [Google API 服务用户数据政策](https://developers.google.com/terms/api-services-user-data-policy?hl=zh-CN)，确认接受后完成创建。

## 3. 创建 Web 客户端

进入[客户端](https://console.cloud.google.com/auth/clients)，点「创建客户端」。应用类型选 **Web 应用**。即使成员在 Android 登录，也由本站服务端接收 Google 回调。客户端名称只供管理员在控制台辨认。

![Google 控制台选择 Web 应用，客户端名称示例为 FlareTune Web](images/google-cloud-web-zh.jpg)

页面上有两处「添加 URI」。找到下方的 **已获授权的重定向 URI**，粘贴第 1 步复制的完整地址。上面的「已获授权的 JavaScript 来源」可以留空。

![JavaScript 来源留空，完整回调地址填在已获授权的重定向 URI 下](images/google-cloud-callback-zh.jpg)

点「创建」后，立即把同一客户端的 Client ID 和 Client Secret 存到安全位置。[Google 仅在创建时显示完整的新密钥](https://support.google.com/cloud/answer/15549257?hl=zh-CN)。不要把凭据放进聊天、截图、仓库或公开教程。

## 4. 保存并验证

1. 回到 FlareTune，在第 1 步的弹窗中填入 Client ID 和 Client Secret，点「保存 Google 配置」。确认 Google 登录开关已打开。开关单独保存，刷新后应显示「已启用」。

![FlareTune 系统设置中显示 Google 登录已启用](images/google-login-enabled-zh.jpg)

2. 成员先用本站密码登录，打开「设置 → 账号与安全 → 登录与接入 → Google 登录」，点「绑定 Google」。验证当前本站密码，再选择本人的 Google 账号。已经绑定的成员可直接进行下一步。
3. 保持原窗口登录，另开隐私窗口，访问第 1 步选定的地址，点「使用 Google 登录」。回到原账号并看到原有收藏和歌单，才算完成验证。

每个实例内一对一绑定。Google 登录不会自动创建成员、按相同邮箱关联账号或修改角色。换绑时先用本站密码解绑，这会退出该账号在所有设备上的会话。重新用密码登录后即可绑定其他 Google 账号。停用账号和待强制改密账号不能使用 Google 登录。

## 受邀使用和公开发布

FlareTune 登录只请求 `openid email`。仅使用这些基础身份权限时，Google 的 [Testing 例外](https://support.google.com/cloud/answer/15549945?hl=zh-CN)允许成员直接登录，无需逐个添加测试用户，也不适用七天授权过期规则。单位账号仍可能受组织限制。增加其他权限后需要重新核对适用条件。

准备面向公众开放时，在「品牌塑造」核对应用主页、隐私政策、服务条款和授权域名，在「目标对象」检查发布状态。按[品牌验证要求](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)处理域名所有权和审核。Google 的发布状态与本站开关分别管理。

更换客户端前先确认密码登录可用，保留旧配置的安全备份，在新客户端重新登记精确回调。保存后用已绑定账号走完第 4 步。若验证失败，用仍登录的管理员窗口恢复原 Client ID、配套密钥和回调来源。旧项目仍有其他实例或服务使用时要继续保留。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 登录页没有 Google 按钮 | 确认开关已开，密钥可用，浏览器与 Worker 看到的协议、域名和端口都与「回调来源」一致。自定义域名和 `workers.dev` 是两个入口，当前每个实例只配置一个来源。 |
| `redirect_uri_mismatch` | 核对 Google 控制台中的客户端 ID，重新复制完整 URI，特别检查端口、`/auth/google/callback` 和末尾斜杠。 |
| 提示尚未绑定 | 先用本站密码完成绑定。邀请新成员时，管理员应先创建站内账号，成员首次登录后完成改密。 |
| 登录失败或过期 | 在同一个浏览器中重新发起一次，不要转发回调链接或在多个标签页同时授权。 |
| 更换密钥后不可用 | Client ID 不变时，留空保留已有密钥。更换 Client ID 或轮换 `SETUP_SECRET` 后，重新填入匹配的 Client Secret。关掉登录开关会保留已有绑定。 |

## 本地开发

[本地回环地址可以使用 HTTP](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation)。按 [Google OAuth 政策](https://developers.google.com/identity/protocols/oauth2/policies)，开发与生产环境应分别使用不同的项目。让 Web 页面、Worker 请求和回调共用同一个来源。若站点实际运行在 `http://127.0.0.1:8789`，Google 中填写 `http://127.0.0.1:8789/auth/google/callback`。`localhost` 和 `127.0.0.1` 不能混用。

[日常开发](local-development.md)的 Vite 端口 `3000` 会代理到 Worker 端口 `8789`，两端看到的来源可能不同。`npm run preview` 的隔离环境也会阻止对 Google 的请求。验证真实登录时，优先使用已部署的开发站固定域名。
