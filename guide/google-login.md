# Google 登录

[简体中文](google-login.md) · [English](google-login.en.md)

如果你觉得每次换浏览器都要输用户名密码有点麻烦，可以为 FlareTune 开启 **Google 登录**。

这是一个可选功能，默认关闭。它的设计原则很克制：
- **只绑定已有账号**：Google 登录不会自动注册新用户，也不会按相同邮箱强行合并账号，完全不影响成员的角色、歌单和私人数据。
- **本地密码依然保留**：开启 Google 登录后，原来的用户名密码登录照常可用，首次部署初始化也依然需要设置密码。

---

## 第一步：管理员完成配置

### 1. 在 Google Cloud 创建 OAuth 客户端

打开 [Google Cloud Console](https://console.cloud.google.com/)（用已有项目即可），配置好 OAuth 同意屏幕后，创建一个类型为 **Web application（Web 应用）** 的 OAuth 客户端，记下生成的 **Client ID** 和 **Client Secret**。

> 如果你的 OAuth 应用还处于「测试（Testing）」状态，记得在 Google 控制台里把需要登录的成员邮箱加进「测试用户（Test users）」名单。

### 2. 在 FlareTune 后台填入配置

1. 用管理员账号登录，进入「设置 → 系统设置 → Google 登录」，点击「修改配置」。
2. 填入刚才拿到的 **Client ID** 和 **Client Secret**。
3. 填写**固定回调来源**，例如 `https://music.example.com`。
   - 只写「协议 + 域名（+ 端口）」，**不要**加路径，也**不要**带末尾斜杠 `/`。
   - 生产站点必须使用 HTTPS；如果是本地开发调试，可以填 `http://127.0.0.1:8790` 这样的固定地址。
4. 弹窗里会自动拼出一条完整的回调地址，例如：
   `https://music.example.com/auth/google/callback`
   把它完整复制到 Google 控制台的 **Authorized redirect URIs（已获授权的重定向 URI）** 中并保存。登录和绑定共用这一条地址，必须一字不差。
5. 保存 FlareTune 配置，再打开卡片右侧的启用开关（开关会立即生效）。

配置完成后，访问这个域名的登录页时，就能看到「使用 Google 登录」按钮了。

> **关于密钥安全**
> - Client Secret 会用 `SETUP_SECRET` 加密存在服务端，不会明文回显。以后修改其他项时留空即可保留原密钥；如果更换了 Client ID，需要同时录入对应的新 Secret。
> - 如果日后轮换了 `SETUP_SECRET`，需要回来重新填一次 Google Secret（本地密码登录不受影响）。
> - 关闭开关后，只是隐藏登录入口，成员已有的绑定关系仍会保留。

---

## 第二步：成员绑定自己的 Google 账号

管理员开启功能后，每位成员可以按自己的意愿决定要不要绑定：

1. 先用原来的 FlareTune 用户名和密码登录站点。
2. 进入「设置 → 连接与设备 → Google 登录」，点击「绑定 Google」。
3. 验证一下当前的本站密码，然后按页面跳转选择你的 Google 账号并确认授权。
4. 绑定成功后，下次就能直接点「使用 Google 登录」免输本站密码进入站点。

### 几个实用规则
- **一对一绑定**：一个 Google 账号只能绑定一个 FlareTune 账号。
- **安全解绑**：想换绑另一个 Google 账号时，先解绑再重新绑定。解绑需要验证本站密码，并会自动退出该账号在其他设备上的登录状态，但你的歌单、收藏和听歌记录全部会保留。
- **状态保护**：被停用的账号，或者系统要求必须先改密码的账号，暂时无法使用 Google 登录。

---

## 常见问题排查

| 遇到什么提示 | 检查哪里 |
| --- | --- |
| **redirect_uri_mismatch（回调不匹配）** | 核对你在浏览器打开的网址来源、FlareTune 后台填的固定来源，以及 Google 控制台里的完整回调地址三者是否完全一致。 |
| **登录页看不到 Google 按钮** | 确认 Google 登录开关已打开、Client ID / Secret 已保存，并且当前访问的域名与后台配置的「固定回调来源」完全一致（注意不要通过另一个反代域名访问，否则浏览器 Cookie 无法完成回调）。 |
| **提示登录事务已过期或失败** | 直接在当前浏览器重新点一次登录即可，不要把回调链接复制到别的浏览器里打开。如果同时开了多个标签页发起授权，只有最新那一个会生效。 |
| **提示账号尚未绑定** | 就算你的 Google 邮箱和站内资料一样，也不会自动关联。请先用本站密码登录，去设置里完成绑定。 |

协议参考：[Google Web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
