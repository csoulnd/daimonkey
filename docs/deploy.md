---
title: "部署与搬迁手册"
type: reference
status: active
---

# 部署与搬迁手册

当前发布分支为 `learn/published-20261223`。下列首次安装命令仅适用于已核对发布版本的全新环境。已有站点换机前先读[恢复核对表](#restore-check)。

## 1. 前置依赖矩阵

| 项 | 要求 | 说明 / 自检 |
|---|---|---|
| 操作系统 | Ubuntu 24.04+ / Debian 12+，x86_64 | 更旧的系统 Python/Node 版本不足，需先升级 |
| Python | ≥ 3.11（含 venv/ensurepip） | `python3 --version`；bootstrap 会安装 `python3-venv` |
| Node.js | ≥ 18（含 npm） | `node -v`；pi 运行时依赖 |
| pi | `@earendil-works/pi-coding-agent@1.3.0`（锁定） | bootstrap 用 npm 全局安装，复跑时版本不符会重装 |
| 系统工具 | git、sqlite3、curl、tar、sha256sum | bootstrap 自动 apt 安装（`--skip-system-deps` 可跳过） |
| 端口 | TCP 8080（可改） | 云厂商安全组/防火墙需放行；服务默认监听 `0.0.0.0` |
| 磁盘 | ≥ 10GB 可用 | raw 归档、知识库快照、备份都在本机 |
| 内存 | 建议 3.3GB；最低 2GB | 规格 10 并发 / 20 在线，护栏见 `skills/load-optimization` |
| GitHub SSH key | 可选 | 知识库同步走 `git@github.com:...`；没有 key 时该功能失败但站点不受影响 |
| AI 密钥 | 可选 | `data/assistant.env` 内的 `DEEPSEEK_API_KEY`；网页只读问答无需外部模型，后台工作流另行配置 |
| systemd | 建议可用 | bootstrap 安装并 `enable --now`；容器内无 systemd 时用 `--no-service` 手动起 |

> 当前对外仅提供 HTTP（8080），未启用 HTTPS。

## 2. 首次安装（全新服务器）

```bash
git clone --branch learn/published-20261223 <仓库地址> <安装目录>
cd <安装目录>
sudo bash deploy/bootstrap.sh                      # 默认 0.0.0.0:8080
# 或指定端口/运行用户：
sudo bash deploy/bootstrap.sh --host 0.0.0.0 --port 8080 --run-as www-data
```

bootstrap 的七个步骤（每步幂等，可重复执行）：

1. 系统依赖：Python ≥3.11、Node ≥18、git、sqlite3、curl；缺什么装什么。
2. pi 运行时：锁定安装 `@earendil-works/pi-coding-agent@1.3.0`。
3. `.venv` + `pip install -r requirements.txt`。
4. 可选恢复：`--restore <backup.tar.gz>`（见第 4 节）。
5. 数据库：旧库自动跑 `scripts/migrate_relpath.py` → `--init-db`；`dist/` 不存在则 `--build`。
6. 安装 `/usr/local/bin/userctl`（包装器写入实际安装路径，任意目录可执行）。
7. 渲染并安装 `/etc/systemd/system/daimonkey.service`，`enable --now`，做 HTTP 健康检查。

完成后：

```bash
userctl add <用户名>                 # 交互式建号（≥8 位密码）
curl -I http://127.0.0.1:8080/       # 200
systemctl status daimonkey           # active (running)
journalctl -u daimonkey -f           # 实时日志
```

> 服务运行用户默认取 `sudo` 发起者（或当前用户）。bootstrap 会把 `data/`、`.venv/`、`dist/` 的属主改为该用户，确保服务可读写。

常用参数：

| 参数 | 作用 |
|---|---|
| `--host` / `--port` | 监听地址与端口 |
| `--run-as USER` | systemd `User=`（默认 sudo 发起者） |
| `--restore FILE` | 从备份恢复数据后建站 |
| `--force` | 覆盖非空 `data/`（旧目录改名为 `data.pre-restore-<时间>`） |
| `--rebuild` | 强制重建 `dist/` |
| `--no-service` | 不写 systemd、不启动（搬迁演练/调试） |
| `--bin-dir DIR` | `userctl` 安装目录（演练时指向临时目录） |
| `--skip-system-deps` | 跳过 apt（依赖已手工就绪） |

## 3. 服务管理

```bash
systemctl status daimonkey
systemctl restart daimonkey          # 重启（Restart=always，崩溃自动拉起）
systemctl stop daimonkey
journalctl -u daimonkey -n 100       # 最近日志
journalctl -u daimonkey --since "-10 min"
```

- 单元文件源：`deploy/daimonkey.service`（占位符由 bootstrap 渲染，目标 `/etc/systemd/system/daimonkey.service`）。
- 只托管常驻的 `serve.py`；**不加采集定时器**（产品约定：数据手动更新）。
- `git pull` 更新代码后需 `sudo systemctl restart daimonkey` 才会加载新代码；bootstrap 在单元无变化时不会重启服务（避免误杀进行中的更新）。先看 `GET /api/v1/update/status` 是否为 running。
- 更新子进程日志仍在 `data/logs/update-*.log`；看门狗 25 分钟超时。
- 无 systemd 的环境：`scripts/serve.sh --host 0.0.0.0 --port 8080` 前台运行。

## 4. 换服务器（备份 → 恢复闭环）

### 4.1 旧机备份

```bash
deploy/backup.sh                       # 默认输出到 ~/daimonkey-backups/
deploy/backup.sh --out /var/backups    # 指定目录
```

备份内容：

- SQLite 热备（`sqlite3 .backup`，含 WAL 中未落盘数据；`integrity_check` 校验）
- `data/` 关键内容：`assistant.env`、`assistant_secret`、`update_password.sha256`、`snapshots/`、`raw/`、`knowledge-repo/`、`knowledge-<用户>-repo/`、`knowledge_search*.json`、`update_status.json`
- `manifest.json`（格式版本、主机、git commit、行数统计）+ `SHA256SUMS`
- **排除**：`dist/`（可重建）、`data/cache/`（可再生）、`data/logs/`（诊断信息）
- 归档权限 600，内含账号哈希与密钥，按敏感文件保管

<a id="restore-check"></a>
### 4.2 新机恢复前的人工核对

1. 保留原机与最近可信快照。记录当时已验收的完整发布 SHA、仓库、对应文件哈希和任何未归档差异。默认安装树可能仍在 main 并按文件部署。备份脚本的 `manifest.json.git_commit` 只取安装树 HEAD，可能为空，也不包含工作区改动。
2. 在隔离环境确认归档来源及独立保存的整包校验值。检查路径、归档格式、版本和清单，在安全暂存区核对 `SHA256SUMS` 的覆盖和内容。内置校验仅覆盖打包的 data 文件，不认证 manifest 或代码。缺失校验工具、清单、文件或校验失败时停止。现有 bootstrap 可能仅警告后继续，此处是人工前置条件。
3. 比对备份记录、部署记录和可信远端发布历史。使用已验证的完整 SHA 检出干净工作树，确认该提交属于对应发布历史，核对部署文件哈希及数据格式。记录不符或无法解释时停止。不可直接启动默认 main、归档中的任意 SHA 或最新分支尖端。
4. 备份脚本当前未包含 `data/public-news/`，也排除 `dist/`。另行保全并校验独立新闻快照、dist/inference-feed.json、data/frontier-check.lock 及公开产物。未确认可恢复前不要切换服务或启用调度。
5. 仅在隔离新机空目录、禁用外部任务的条件下审阅对应版本的 `bootstrap.sh --restore` 流程。避免默认覆盖或使用 `--force`。核验数据迁移、公开页面、只读助手和匿名权限边界后再决定切换。密钥、账号及归档均不进入 Git。

### 4.3 GitHub SSH key 迁移（知识库同步）

知识库同步拉取 `git@github.com:csoulnd/InferTechNote.git`（以及各用户自配仓库）：

```bash
# 旧机
ls ~/.ssh/                        # id_ed25519 / id_rsa / known_hosts
# 新机（复制到服务运行用户的家目录，权限 600/700）
scp ~/.ssh/id_* ~/.ssh/known_hosts <新机>:~/.ssh/
chmod 700 ~/.ssh && chmod 600 ~/.ssh/id_* ~/.ssh/known_hosts
ssh -T git@github.com             # 看到 "successfully authenticated" 即可
```

没有 key 时：知识库同步报错、其他功能（榜单/新闻/账号/溯源）不受影响。HTTPS git 在某些网络被阻断，代码默认走 SSH；如需更换地址，用 `KNOWLEDGE_GIT`/`KNOWLEDGE_URL` 环境变量覆盖（见 `collector/knowledge.py`）。

## 5. 数据更新

公开新闻独立采集，见第 12 节。旧全量更新包含其他来源、评分、清理和建站，不能用作新闻补跑或恢复验收。

## 6. 备份策略

- 手动：`deploy/backup.sh`；建议每次大更新后、换机前各做一次。
- 旧备份 timer 不在当前启用清单。计划与实际备份结果需分别核验。版本和校验要求见第 4.2 节。

## 7. 自检与验收

```bash
bash scripts/check_env.sh                 # 环境/数据源/systemd/pi/SSH 自检，报告 env_report.md
.venv/bin/python scripts/verify.py        # 页面/溯源/体积 + 部署防回归（相对路径、硬编码、交付件）
deploy/smoke.sh                           # 在线检查（服务/账号/溯源/知识库/测试/verify）
deploy/smoke.sh --all                     # + 搬迁演练 + systemd 重启演练（D6 验收）
```

`smoke.sh --relocation` 会：备份 → 新目录 `bootstrap --restore --no-service`（临时端口）→ 临时实例全检（首页、账号数、登录、溯源、知识库、单测、verify）→ 清理。`--restart` 会 `systemctl restart` 并检查进程更换、服务自愈、journal 可查。

## 8. 可搬迁性约定（防回归）

- `raw_payloads.body_path` **只存相对 `DATA_DIR` 的路径**（`raw/<源>/<日期>/<hash>.json.gz`），读取时拼当前数据目录；旧绝对路径用 `scripts/migrate_relpath.py` 迁移（幂等）。
- 禁止在代码/文档中硬编码具体安装目录；`verify.py` 会扫描仓库文本文件（白名单仅 `docs/PLAN-deploy.md` 的历史记录）并在库内发现绝对路径时失败。
- `data/` 是唯一可变数据目录；`dist/` 可随时重建；部署脚本只写 `data/`、`dist/`、`.venv/` 与 systemd 单元。
- `dist/api/v1/raw` 只导出 `collector/registry.yaml → retention.raw_api_days`（默认 14 天）内的原始响应；全量清单在 `dist/api/v1/raw/index.json`（id/来源/时间/大小/是否导出），更早条目仍走 `dist/raw/<id>.html` 溯源页。
- 密钥只进 `data/`（600），不进 git、不进镜像、不进文档。

## 9. 排障

| 症状 | 排查 |
|---|---|
| bootstrap 报 Python < 3.11 | 升级到 Ubuntu 24.04+/Debian 12+，或手工装新版 Python 后加 `--skip-system-deps` |
| 报 Node < 18 | 升级 Node（≥18）后重跑；旧发行版 apt 源版本不足 |
| 端口被占用，服务起不来 | `ss -ltnp \| grep 8080`；常见为旧 `nohup serve.py`，停止后重跑 bootstrap |
| 服务 active 但页面 502/超时 | 等构建完成（`data/update_status.json`）；看 `journalctl -u daimonkey` |
| 知识库同步失败 | `ssh -T git@github.com`；确认服务用户有 key、remote 为 SSH |
| 恢复后溯源 404/断链 | 跑 `scripts/migrate_relpath.py`；`verify.py` 第 5 节会列出缺失文件 |
| 备份报 sqlite3 不可用 | 安装 `sqlite3` CLI；脚本自带 Python 备份 API 兜底 |
| 重启后未自启 | `systemctl is-enabled daimonkey`；未 enabled 则 `sudo systemctl enable --now daimonkey` |

## 10. 文件清单

| 文件 | 作用 |
|---|---|
| `deploy/bootstrap.sh` | 一条命令安装/恢复/托管 |
| `deploy/backup.sh` | 热备 + 数据打包（排除 dist/cache） |
| `deploy/smoke.sh` | 在线检查 + 搬迁/重启演练 |
| `deploy/daimonkey.service` | systemd 单元模板（bootstrap 渲染） |
| `deploy/pi-ext/ops-guard.ts` | 已撤运维模式的历史工具策略（拦截/审批/审计） |
| `deploy/pi-ext/ops-policy.json` | 旧运维模式历史策略 |
| `deploy/sudoers.d/daimonkey` | 服务用户最小 sudo 授权（仅延时重启 wrapper） |
| `deploy/ops-rollback.sh` | 历史降权回滚工具，非当前恢复步骤 |
| `deploy/daimonkey-public-news.timer/.service` | 当前独立公开新闻单元（见 §12） |
| `deploy/daimonkey-frontier.timer/.service` | 独立推理版本检查（见 §12） |
| `deploy/daimonkey-news.timer/.service` | 每日新闻采集定时器与单元（历史，当前未启用） |
| `deploy/daimonkey-update.timer/.service` | 每周全量更新定时器与单元（历史，当前未启用） |
| `deploy/daimonkey-backup.timer/.service` | 每周备份定时器与单元（历史，当前未启用） |
| `deploy/install-timers.sh` | 旧三任务安装器，不用于当前部署 |
| `scripts/opsctl.py` | 运维 CLI：status/logs/restart/deploy-check |
| `scripts/migrate_relpath.py` | body_path 绝对→相对迁移（幂等） |
| `scripts/check_env.sh` | 环境与依赖自检 |
| `scripts/verify.py` | 站点验收 + 部署防回归 |

## 11. 旧运维 Agent 已撤

保留非特权服务身份。网页仅提供本地公开检索和本人问答会话管理。历史工具会话只读，不回放。旧 RPC、审批和运维授权步骤只供历史追溯，恢复时不重新开放工具或增设提权规则。

## 12. 公开新闻定时任务

公开新闻与推理版本检查独立运行。新闻单元为 `daimonkey-public-news.timer`，由同名 service 执行 `python -m scripts.news_refresh daily`。北京时间每日 06:30 起随机延迟最多 10 分钟。Persistent 只补一次触发，不能证明采集成功或历史完整。核对 timer、服务退出结果、检查时间、来源处理结果和发布快照。

```bash
systemctl list-timers --all 'daimonkey-*'
systemctl show daimonkey-public-news.service -p ExecMainExitTimestamp -p Result -p ExecMainStatus
```

旧 `deploy/install-timers.sh` 会启用旧新闻、每周全量更新及备份三个任务，不用于还原当前配置。恢复前先逐项审查单元、写入范围及调度许可，不自动启用。

### 推理前沿独立版本检查

`daimonkey-frontier.timer` 每天北京时间 15:30 触发，精度一分钟，错过不补。用站点用户和 venv 单次执行，只读取四个 GitHub 官方 releases 列表。每天按 UTC 日期限一次尝试，含试运行。与 Stars 共享匿名限额，响应剩余额度低于 36 即停止。运行中每源至多 1 次 GET、1 MiB 正文、9 秒单项网络超时，服务启动限 60 秒。不使用凭据、不追随重定向、无重试。只原子替换 dist/inference-feed.json（不另生成 gzip）。全批有效才改变条目，失败保留上次条目并记录来源状态。检查不自动改写人工精选、论文或版本表。

在已核验的站点根目录，以 daimonkey 用户操作。先恢复可信快照和日额度标记，首次安装且确认无历史标记时才创建空锁。只安装以下两个单元。已有同名文件时先校验并备份，不覆盖本地改动。

```bash
test -f data/frontier-check.lock || (umask 077 && touch data/frontier-check.lock)
units=$(mktemp -d)
for ext in service timer; do
  sed "s|__INSTALL_ROOT__|$PWD|g" "deploy/daimonkey-frontier.$ext" > "$units/daimonkey-frontier.$ext"
done
systemd-analyze verify "$units/daimonkey-frontier.service" "$units/daimonkey-frontier.timer"
sudo install -m 0644 "$units"/daimonkey-frontier.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now daimonkey-frontier.timer
systemctl list-timers --all daimonkey-frontier.timer
systemctl show daimonkey-frontier.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp
journalctl -u daimonkey-frontier.service -n 8
```

只启用 timer，不手工启动 service。日志中 daily-budget-used 代表本日已有尝试，此次请求数为零。另查 ok、added、changed_at 和每源 last_ok，退出成功不能证明新增。超时或进程被终止时看服务日志，公开状态可能仍是上一次。恢复后须先核对当天额度，避免重复检查。

停用用 `sudo systemctl disable --now daimonkey-frontier.timer`。等待该 service 自然退出，恢复此前核验的代码、页面及必要的快照，保留当天额度和可用记录。新装单元可单独移出 /etc/systemd/system 后执行 `sudo systemctl daemon-reload`，不要改动新闻单元或运行旧安装器。


## 13. 站点基址与安全 Cookie（环境变量，2026-10-21）

canonical、`sitemap.xml`、`robots.txt` 里的绝对 URL 与 Cookie 的 `Secure` 属性由两个环境变量控制，
不写进 `registry.yaml`——配置跟着部署走：

| 变量 | 作用 | 取值与时机 |
|---|---|---|
| `DM_SITE_URL` | canonical / `sitemap.xml` / `robots.txt` 的站点基址（`collector/seo.py → site_base_url`） | **生产必须设置**，本站用公网 IP：`http://106.12.30.116:8080`（不带结尾斜杠、不带路径）。**未设置时输出 `http://<host>` 占位**，产物里会带「DM_SITE_URL 未设置」注释 |
| `DM_SECURE_COOKIES` | 登录/会话 Cookie 是否追加 `Secure`（`scripts/serve.py → secure_cookies_enabled`） | 仅在外部反向代理负责 HTTPS 时设为 `1`（`true/yes/on` 同义）；**当前仅 HTTP 阶段保持关闭**（不设置或 `0`），否则浏览器丢弃 Cookie、直接登录不上 |

两项都写在 `deploy/daimonkey.service` 的 `[Service]` 段 `Environment=` 上；模板里已留**注释示例**（当前 HTTP 阶段不启用）：

```ini
Environment=DM_SITE_URL=http://106.12.30.116:8080
# 仅外部反向代理负责 HTTPS 时需要，当前仅 HTTP 不启用：
# Environment=DM_SECURE_COOKIES=1
```

- `DM_SITE_URL` 在**构建期**读取：改后要重新 `--build`（或全量更新），dist 里的 canonical/sitemap/robots 才会更新；
- `DM_SECURE_COOKIES` 在**服务启动时**读取：改后 `systemctl restart daimonkey` 生效；
- 走 bootstrap 托管时改模板后重跑 `sudo bash deploy/bootstrap.sh --host <host> --port <port>`（会重新渲染 `/etc/systemd/system/daimonkey.service` 并 `daemon-reload`），不要手改 `/etc` 下的单元副本。

验收（在安装目录下）：

```bash
grep -o 'Sitemap: .*' dist/robots.txt            # 应为 DM_SITE_URL 的站点基址，不应出现 <host>
grep -i 'DM_SITE_URL 未设置' dist/robots.txt dist/sitemap.xml   # 应无输出（有输出=仍在使用占位）
```
