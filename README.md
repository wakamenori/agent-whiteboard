# agent-whiteboard

AI エージェントが `wb` CLI から操作し、人間がブラウザで同時に編集できるローカルホワイトボードです。

## 前提

- Node.js 24 以上（[mise.toml](mise.toml) では Node 26.13.1、pnpm 12.23.0 を指定）
- pnpm
- macOS（`pnpm daemon:*` の常時起動スクリプトを使用する場合）

## 初回セットアップ

1. 依存関係をインストールしてビルドします。

```bash
pnpm install
pnpm build
```

2. `wb` コマンドを PATH の通ったディレクトリにリンクします。

```bash
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/cli/index.js" ~/.local/bin/wb
```

3. 動作確認します。

```bash
wb --help
```

エージェント向けスキル定義は [skills/agent-whiteboard/SKILL.md](skills/agent-whiteboard/SKILL.md) にあります。各エージェント（Claude / Codex / Gemini）のスキルディレクトリへシンボリックリンクを貼るには次を実行します。

```bash
pnpm skill:install
```

## 常時起動（macOS launchd）

固定ポートでサーバを常駐させると、ブラウザの URL が固定され、`wb` コマンド実行時の自動起動待ちがなくなります。

1. `pnpm build` 済みであることを確認し、LaunchAgent を登録して起動します。

```bash
pnpm daemon:install
```

既定では以下の設定で起動します。

- ラベル `com.agent-whiteboard.server`
- ポート `47817`（`--port <n>` または環境変数 `WB_LAUNCHD_PORT` で変更可能）
- データディレクトリ `~/.agent-whiteboard`（`--data-dir <dir>` または環境変数 `WB_DATA_DIR` で変更可能）
- plist 出力先 `~/Library/LaunchAgents/com.agent-whiteboard.server.plist`
- ログ出力先 `~/.agent-whiteboard/launchd.log`

`wb` CLI は `WB_PORT` と `WB_SERVER_URL` が未設定のとき `<data-dir>/server.json` から稼働中サーバを検出します。常駐サーバ起動中は、通常の `wb` コマンドもそのまま固定ポートの常駐サーバへ接続します。

### 管理コマンド

- 状態確認 `pnpm daemon:status`
- 再起動 `pnpm daemon:restart`
- 停止と plist 削除 `pnpm daemon:uninstall`

### 別マシンでの更新手順

`dist/` と LaunchAgent の plist は git 管理外です。`git pull` 後にビルドして常駐サーバを再起動します。

```bash
git pull
pnpm install
pnpm build
pnpm daemon:restart
```

初回導入時は `pnpm daemon:restart` の代わりに `pnpm daemon:install` を実行します。

## ボードの iCloud Drive 同期（任意）

複数 Mac でボードを共有する場合は、サーバ停止状態で `~/.agent-whiteboard/boards` を iCloud Drive 配下への symlink に置き換えます。

```bash
mkdir -p "$HOME/Library/Mobile Documents/com~apple~CloudDocs/agent-whiteboard/boards"
ln -s "$HOME/Library/Mobile Documents/com~apple~CloudDocs/agent-whiteboard/boards" ~/.agent-whiteboard/boards
```

## 開発

常駐サーバと同じデータディレクトリで開発用サーバを起動すると `boards.lock` が衝突します。開発時は別の `WB_DATA_DIR` と `WB_PORT` を指定します。

```bash
WB_DATA_DIR=/tmp/wb-dev WB_PORT=43999 pnpm dev:server
WB_PORT=43999 pnpm dev:web
```

変更後の検証はリポジトリルートで以下を実行します。

```bash
pnpm check
```

## 環境変数

| 変数              | 用途                                          | 既定値                                          |
| ----------------- | --------------------------------------------- | ----------------------------------------------- |
| `WB_DATA_DIR`     | ボード・アセット・`server.json` の保存先      | `~/.agent-whiteboard`                           |
| `WB_PORT`         | `wb serve` および CLI 固定接続時のポート      | `43817`（未指定時は空きポートへフォールバック） |
| `WB_SERVER_URL`   | 接続先サーバ URL の明示指定（自動起動しない） | 未設定                                          |
| `WB_LAUNCHD_PORT` | `pnpm daemon:install` の既定ポート            | `47817`                                         |
| `WB_CHROME_PATH`  | `wb screenshot` が使う Chrome / Chromium パス | 自動検出                                        |
