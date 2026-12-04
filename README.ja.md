# whatsapp-mcp

<a href="https://hackergit.org/r/finereli/whatsapp-mcp"><img src="https://hackergit.org/badge/finereli/whatsapp-mcp.svg?style=rank" alt="Hacker News" height="55"></a>

> これは [README.md](README.md) の日本語訳です。

ChatGPT、Claude、Grok をあなたの WhatsApp につなぎます。あなた自身のメッセージ履歴を対象とする読み取り専用の MCP サーバーで、履歴は暗号化して保存され、オープンソースです。

WhatsApp Web をリンクするのと同じやり方でスマートフォンを一度リンクすれば、それ以降はどの MCP クライアントからでもチャットを検索・閲覧できます。送信は一切できません。

作者は [@finereli](https://x.com/finereli) です。質問やバグ報告はこのリポジトリの Issue か、X で私までお願いします。

使い方には2通りあります:

- **[whatsapp.finereli.com](https://whatsapp.finereli.com) で使う。** これが手軽な方法です。Google でサインインし、スマートフォンで QR コードを読み取り、`https://whatsapp.finereli.com/mcp` をエージェントに追加します。無料ベータで、座席数とアカウントごとのサイズに上限があります。メッセージは保存時に暗号化されますが、ログインサービスは私が運営しているため、原理的には私があなたの鍵を導出できてしまいます。その意味は下の「何を保証し、何を保証しないか」に正確に書いてあります。私を信頼したくない場合は、自分のコピーを動かしてください。
- **自分のコピーを動かす**（自分の Cloudflare アカウントで）。以下のセットアップガイドはこの方法を扱います。費用は Cloudflare の月数ドル程度で、鍵はあなただけが知るパスワードから生成されます。他の人のためにサービスとして動かすこともできます。「他の人のために動かす」を参照してください。

ホスト版のセットアップは、エージェントに任せるのが一番簡単です。Claude、ChatGPT、Grok にこれを貼り付けてください:

> Set up WhatsApp for me via https://whatsapp.finereli.com. Read https://whatsapp.finereli.com/llms.txt and walk me through it.

エージェントにはこんなことを聞けます:

- “What did Dana say about the flights?”
- “Find every message where someone mentioned the lease, across all my chats.”
- “Summarize what I missed in the family group this week.”

## 仕組み

あなたのスマートフォンが信頼できる唯一の情報源であり続けます。サーバーは、エージェントが通信するリンク済みデバイスです。

WhatsApp に接続しっぱなしにはなりません。エージェントが何かを求めると、接続し、前回以降 WhatsApp がキューに溜めたものを回収して、それを自分のデータベースに書き込み、切断します。スマートフォンは通常どおり動作し、通知も届き続けます。

メッセージは Cloudflare の Durable Object 内の SQLite データベースに保存されます（1人につき1つ）。その人本人のサインインから得られる鍵で封印されます。

## 何を保証し、何を保証しないか

**読み取り専用です。** WhatsApp に対して送信・編集・削除を行うツールは存在しません。

**メッセージは保存時に暗号化されます。運営者が読めるかどうかは、動かし方によります。**
- **自分のコピー**（`OWNER_PASSWORD`）: 鍵はあなたのパスワードから生成されます。マスターキーもリカバリキーもありません。Cloudflare も、データベースをコピーした誰かも、そのパスワードなしに保存済みメッセージを読むことはできません。
- **ホスト型サービス**（`OPEN_SIGNUP`）: 利用者はログインサービス（login.finereli.com）経由で Google サインインし、そのサービスが毎回同じ鍵をサーバーへ渡します。データベースの漏洩、バックアップの盗難、ホスティングアカウントの中を覗かれても、見えるのはノイズだけです。ただしログインサービスの運営者はその鍵を導出できるため、この暗号化は運営者に対する錠にはなりません。運営者はそう明言していますし、コードはオープンソースです。自分のコピーを動かせば、その懸念自体が消えます。
- 各アカウントにはランダムなデータキーが割り当てられます。これがあなたの所有物すべてを暗号化します: メッセージ本文、チャット名と連絡先名、エージェントが保存した名前、WhatsApp のセッションキー。
- データキーは、そのパスワードまたはログインキーでロックされた形でのみ保存されます（PBKDF2-SHA256、パスワードの場合は 600,000 ラウンド。Cloudflare が1回の呼び出しに上限を設けているため、100,000 ラウンドを6回チェーンして実行し、その後 AES-256-GCM）。データベースをコピーした誰かも、その鍵なしに保存済みメッセージを読むことはできません。
- 電話番号とチャット id はデータベース内では鍵付きハッシュに置き換えられるため、相手が誰かを知らなくても並べ替えやグループ化ができます。タイムスタンプ、メッセージの種類、どちら側が送信したかは読み取れる形で残り、各メッセージのおおよその長さも同様です。データベースを持つ者は、チャットの数や活発さや時期は分かりますが、相手が誰で何を言ったかは分かりません。
- 検索は、約128メッセージごとのブロック単位のフィルタを使います。そのブロック内の単語の鍵付きハッシュから構築されます（下の「暗号化されたメッセージの検索」参照）。鍵がなければ、どの単語についてもテストできません。フィルタから分かるのは、ブロックがおよそ何種類の異なる単語を含むか程度です。
- サインインすると、しばらくの間データキーが生成されます。鍵は、エージェントが保持する OAuth トークンとブラウザセッションの中を移動し、それぞれがそのトークンの下で暗号化されます。サーバー側には、あなたのデータを単独で開けるものは何も保存されません。

**これはエンドツーエンド暗号化ではなく、その限界がどこにあるかを正確に知っておくべきです。**
- あなたやエージェントがリクエストを行っている間、サーバーはメモリ内に鍵を持ち、メッセージを平文で扱います。
- サーバーを運営する者は、人々が入力するパスワードを捕捉したり、到着した鍵を読み取ったりする改変コードをデプロイできてしまいます。コードがオープンソースなのはそれを検証できるようにするためであり、自分のコピーを動かせばその懸念は消えます。
- エージェントが読んだ内容は、そのエージェントを運営する会社へ渡ります。
- サーバー自体が、エージェントに答えるためにあなたのメッセージを読まなければならない WhatsApp デバイスであるため、平文で見る必要があります。サーバーから隠したままにする設計では、代わりに検索することができません。

**（自分のコピーで）パスワードを失うと、保存されたコピーを失います。** 誰にもリセットできません。メッセージ自体は WhatsApp に残っているため、再度リンクして、WhatsApp が送ってくる履歴を取り込み直せます。Google サインインには失うパスワードがありません。

**すべて削除できます。** ダッシュボードの “Delete my data” で WhatsApp のリンクが解除され、メッセージ、名前、鍵、アカウントが消去され、すべてのエージェントが切断されます。

**WhatsApp はこれを推奨していません。** オープンソースライブラリ（Baileys）経由で WhatsApp Web と同じプロトコルを使いますが、WhatsApp の規約はそれを推奨していません。これを行うアカウントを WhatsApp が制限または閉鎖する可能性があります。読み取り専用のリンク済みデバイスのリスクは低いものの、ゼロではありません。自分のアカウントで使い、メッセージ送信には使わないでください。

**チャットの相手はこれに同意していません。** 相手からあなたへのメッセージもコピーに含まれます。あなたがそれでよいと思うかどうかは、あなたの判断です。

## 自分のコピーを動かす

必要なのは、Workers Paid プランの Cloudflare アカウント（下の注記参照）、Node 20 以降、そしてあなたのスマートフォンです。

```sh
git clone https://github.com/finereli/whatsapp-mcp
cd whatsapp-mcp
npm install

# 1. A place for the sign-in tokens. Paste the id it prints into wrangler.jsonc.
npx wrangler kv namespace create OAUTH_KV

# 2. A password for your account. 12+ characters. This is what locks your messages.
npx wrangler secret put OWNER_PASSWORD

# 3. Deploy.
npm run deploy
```

Wrangler があなたの URL を表示します。たとえば `https://whatsapp-mcp.your-name.workers.dev` のようなものです。それを開いてください。フロントページに残り2つのステップがあります:

1. **WhatsApp をリンクする。** パスワードでサインインし、WhatsApp で QR コードを読み取ります（設定 → リンク済みデバイス → デバイスをリンク）。スマートフォン自体の上で操作していて画面を読み取れない場合は、代わりに電話番号のオプションを使ってください。最初のリンクで履歴が取り込まれます。ページに進捗が表示され、閉じても構いません。
2. **エージェントを接続する。** MCP クライアントに `https://your-url/mcp` を指定し、求められたらパスワードでサインインします。Claude Code では:

   ```sh
   claude mcp add --transport http whatsapp https://your-url/mcp
   ```

   その後 `/mcp` と入力します。ChatGPT は MCP サーバーをコネクタと呼びます。Grok や MCP を話すその他のものも同じように動作します。

   フロントページには Claude、ChatGPT、Grok のボタンもあります。各ボタンはメッセージ（“Set up WhatsApp for me via your-url. Read your-url/llms.txt and walk me through it.”）をコピーしてアシスタントを開くので、そこに貼り付けます。`/llms.txt` はアシスタント向けに書かれた平文のページです: MCP エンドポイントの場所、その人自身が行う必要のあるステップ、そして正直に伝えるべきことが書かれています。

`OWNER_PASSWORD` での最初のサインインであなたのアカウントが作成されます。その後はアカウント自身のパスワードが有効になるため、後からシークレットを変更しても何も変わりません。独自ドメインを使いたい場合は、`wrangler.jsonc` の末尾のコメントを参照してください。

### Docker で動かす

同じ Worker が、Cloudflare のオープンソースランタイムである workerd の下で、`wrangler dev` 経由で自分のマシンでも動きます。Durable Objects と KV は `./data` 内の SQLite ファイルになり、CPU 制限がないため、初回の大きな取り込みも問題になりません。必要なのは Docker と、https で到達できる手段です: Cloudflare Tunnel、Caddy、Traefik など、TLS を終端できるものなら何でも構いません。

```sh
git clone https://github.com/finereli/whatsapp-mcp
cd whatsapp-mcp
cp .env.example .env    # set PUBLIC_HOST and OWNER_PASSWORD
docker compose up -d --build
```

トンネルまたはプロキシを、`PUBLIC_HOST` 向けに公開ポート（既定では `127.0.0.1:8787`。`.env` の `BIND` と `PORT` で変更可能）へ向け、その後 `https://PUBLIC_HOST` で上のステップ1から続けてください。Worker は OAuth のものを含め、渡す URL をすべて `PUBLIC_HOST` から構築するため、クライアントが使う名前でなければなりません。

Cloudflare と異なる点:
- `./data` がすべてです: メッセージ、WhatsApp セッション、エージェントのトークン。`.env` と一緒にバックアップしてください。パスワードがなければバックアップは読めず、バックアップがなければ読むものがありません。
- `wrangler dev` は開発用サーバーです。1人で使う分には十分持ちこたえますが、背後にフリート（群）があるわけではありません: マシンが落ちれば、エージェントの WhatsApp も落ちます。
- `.env` に `PIN` を設定すると `/debug` が使えます（`curl -H "x-pin: $PIN" http://127.0.0.1:8787/debug`）。リンクが失敗したときにペアリングログを表示します。

### Workers Paid についての注記

大きな履歴の取り込みは一度に大量のデータをデコードするため、Workers の既定の CPU 制限では小さすぎます。`wrangler.jsonc` がその上限を引き上げており、引き上げには有料プラン（月 $5）が必要です。無料プランは試していません。使う場合は `limits` ブロックを取り除き、初回取り込みが不安定になることを覚悟してください。

### 以前のバージョンからのアップグレード

最初のバージョンはメッセージを平文で保存していました。これをデプロイした後の最初のサインインで、保存済みのすべてが暗号化されます。完了するか何も変わらないかのどちらかになる、一段階の処理です。`OWNER_PASSWORD` でサインインしてください。そのパスワードがあなたのデータをロックするものになります。Google ログインのオプションはなくなりました。ログインサービスからは鍵を作れないためです。日次のバックグラウンド取得もなくなりました。理由は次のセクションのとおりです。

## 知っておくべきこと

**同期はエージェントが求めたときに起こります。** 定期的な取得はありません。データキーは誰かがサインインしている間にしか存在せず、バックグラウンドジョブには復号に使うものがないためです。すべての読み取りツールは、保存されたコピーが10分より古ければ、まず WhatsApp から補充します。そのため日常的には何も気づきません。WhatsApp はリンク済みデバイス向けにメッセージを一定期間キューに保持します。数週間誰も使わないアカウントは、WhatsApp が保持していたメッセージを失っている可能性があり、完全な再同期が必要になります: スマートフォンを再度リンクし、WhatsApp が送ってくるものを取り込みます。それが、サーバーに鍵を決して保持しないことの代償です。

**検索は一致するブロックごとに読み、履歴全体は読みません。** メッセージは暗号化されているためデータベースでは検索できませんが、約128メッセージごとの各ブロックには、そのブロックが含み得ない単語を示す小さな鍵付きフィルタが付いています。検索は、単語で除外されるすべてのブロックをスキップし、残りだけを復号します。この方式より前に作られたアカウントでの最初の検索ではフィルタが構築され、そのコストは以前の検索1回分程度（完全な復号を1回）です。複数のクエリでも1回のパスを共有するため、`search_messages` はリストを受け取ります: エージェントは必要な検索をすべて1回の呼び出しにまとめるべきです。

**検索は完全な単語一致です。** 単語は全体が一致します（大文字小文字とアクセントは無視）。複数の単語はすべて現れる必要があり、“quoted words” は順番どおりに連続して現れる必要があり、末尾の `*` は単語の先頭に一致します（`flight*`）。あいまい検索ではなく、ステミングもしません。

**得られるのは WhatsApp が送ってくるものです。** 最初のリンクでは、WhatsApp が新しいデバイスに渡すと決めた履歴が取り込まれます。すべてとは限りません。リンクごとに1回だけ行われます。再度取り込むには、再度リンクしてください（保存されたメッセージは保持され、再取り込みで不足分が埋まります）。

**一部のチャットは電話番号で表示されます。** WhatsApp はリンク済みデバイスにすべての連絡先名を渡すわけではなく、その大半は保存したことのない相手からの単発メッセージです。重要なものについては、エージェントが直せます: 名前のないチャットを一覧し、すでに持っている連絡先ツール（Google Contacts や Gmail のコネクタなど）で番号を照会し、名前を保存します。サーバー自体が連絡先サービスに接続することは決してありません。下の「チャットに名前を付ける」を参照してください。

**メディアは求められたときに取得されます。** 写真、ボイスノート、ドキュメントは `[image]` や `[voice note 12s]` のようなラベルとして現れ、キャプションがあればそれとメディア id が付きます。`get_media` は WhatsApp からファイルを取得してエージェントに渡します。再取得に必要なもの以外は何も保存されません。WhatsApp はファイルを数週間保持し、その後はスマートフォンに再アップロードを求めます。スマートフォンがオンラインでファイルを持っていれば機能します。この機能が追加される前に保存されたメッセージには、再リンクするまでダウンロード情報がありません。

**ボイスノートは文字起こしできます。** Workers AI バインディング（`wrangler.jsonc` に `"ai": { "binding": "AI" }`）があれば、`transcribe_audio` がボイスノートを Cloudflare 上の Whisper に通します。文字起こしはメッセージと一緒に保持されるため、`get_messages` に表示され、`search_messages` でその単語が見つかります。コストは音声1分あたり約 $0.0005 で、あなたの Cloudflare アカウントに請求されます。Docker の下では、このバインディングは依然として Cloudflare を呼び出すため、`wrangler login` が必要です。なければ文字起こしはオフのままにしてください。

**リアクションは返信として現れます。** メッセージへの 🙏 は、送信された時刻にチャット内に `[reacted 🙏 to "the message"]` として、送信した本人から現れます。リアクションを変更すると置き換わり、取り消すと消えます。この機能が追加される前に付けられたリアクションは保存されたことがないため、古いメッセージについては再リンクして再取り込みした場合にのみ現れます。

**再リンク。** スマートフォン側でデバイスが削除されたと言われた場合や、最初からやり直したい場合は、エージェントに `relink` を実行させるか、`/setup` を開いて “Unlink and scan again” を選んでください。新しい QR コードを読み取ります。保存されたメッセージは保持されます。

## 他の人のために動かす

同じコードが、多くの人のためのサービスとして動きます。`OWNER_PASSWORD` を未設定のままにし、`OPEN_SIGNUP=true` を設定します。どちらも設定しなければ誰もサインインできないため、選択を忘れたデプロイメントが見知らぬ人への無料サービスになることはありません。利用者はログインサービス（既定では login.finereli.com。`LOGIN_URL` を自分のものに向けられます）経由で Google サインインします。そのサービスが、相手が誰であるかを伝え、その人向けのデータキーを渡します。その鍵はサービスだけが保持するシークレットから導出されるため、入力したり失ったりするパスワードがありません。サーバーは、Google アカウント id から作った匿名 id と、その人のメールアドレスを、メッセージとは別に保持します。運営者がサービスについて連絡できるようにするためです（アカウントと一緒に削除され、`/debug?u=emails` に一覧されます）。各人は自分の Durable Object と自分の鍵を持ち、他人のデータを見る方法はありません。正直な限界: ログインサービスを運営する者はすべての鍵を導出できるため、利用者にはそう伝え、この保護が漏洩に対するものであって運営者に対するものではないことを理解しておいてください。

ログインサービスは、その `ALLOWED_ORIGINS` にあなたのオリジンを記載しなければならず、求められたときに `/exchange` から鍵を返さなければなりません（`{code, key: true}`）。自作は小さく済みます: 鍵は `HKDF-SHA256(secret, salt = your origin, info = the person's Google id)` で、サーバーにのみ返され（ブラウザには決して返されず）、シークレットは決して変更してはいけません。

```sh
# in wrangler.jsonc vars: "OPEN_SIGNUP": "true", "SIGNUP_LIMIT": "100", and "LOGIN_URL" if not finereli's
```

プライバシーポリシーと利用規約に運営者を表示するため、`OPERATOR_NAME` を設定してください。それらのページはこのコードが何をするかを説明していますが、その文言は法的助言ではありません: 公開して提供する前に、資格のある人に読んでもらってください。

### 上限と、到達したときに知る方法

見知らぬ人向けのサービスには制限が必要です。そのため3つの制限があり、すべて任意の変数です:

- `SIGNUP_LIMIT`: アカウントの最大数。達すると、サインアップにはあなたの連絡先とともに “full for now” ページが表示されます。アカウントを削除すると、その座席が戻ります。
- `MAX_MESSAGES` と `MAX_DB_MB`: 1つのアカウントが保持できる最大量。複数ユーザーモードでの既定は 250,000 メッセージと 300 MB で、`0` でどちらかをオフにできます。最初にリンクした時点で大きすぎる履歴は受け付けられません: スマートフォンのリンクは解除され、受け取ったものはすべて削除され、その理由と連絡先がその人に伝えられます。後から上限を超えたアカウントは、持っているものを保持し、新しいメッセージの追加を止めます。
- `CONTACT_X`: あなたの X ハンドル。それらのページ、規約とプライバシーポリシー、そしてアカウントが満杯または拒否されたときにエージェントが言う内容に表示されます。

座席がなくなりそうなときに知るには、ドメインで [Email Routing](https://developers.cloudflare.com/email-routing/) を有効にし、そこでアドレスを検証し、そのアドレスを `destination_address` とする `ALERT_EMAIL` という名前の `send_email` バインディングと、変数 `ALERT_TO`（同じアドレス）と `ALERT_FROM`（ドメイン上の任意のアドレス）を追加してください。サインアップが100件ごと、`SIGNUP_LIMIT` の80パーセント、そして満杯になったときにメールが届きます。メッセージには件数だけが含まれ、誰かについての情報は含まれません。

すべての座席が埋まると、フロントページはその旨を表示し、サインアップの代わりにウェイティングリストを提供します。リストは `/debug?u=waitlist` にあります（PIN が必要）。`POST /debug?u=waitlist&remove=<email>` で誰かをリストから外せます。日次の cron トリガーがあれば、座席数とウェイティングリスト数が1日1回ログに書き込まれます。

コストは Cloudflare の公表価格からの試算です（実際のフリートで実測したものではありません）:

| Item | Price | Per person, per month |
| --- | --- | --- |
| Workers Paid plan | $5 flat per account, shared by everyone | close to nothing once there are a few people |
| Stored data | $0.20 per GB, 5 GB included | a heavy history is 100 to 300 MB: 2 to 6 cents |
| Compute and Durable Object time | included allowances are large | under a cent |
| First import | a few minutes of CPU, once | under a cent |

既定の上限では、100人で最悪でも月約 $10（全員がストレージ上限に達した場合で、実際には起こりません）。より現実的には $5〜$7 です。重要なコストは Cloudflare ではありません。サポートに割く時間と、下記のリスクです。

検討すべきリスク: すべてのリンク済みデバイスは Cloudflare のデータセンターのアドレスから接続するため、WhatsApp がスマートフォンよりもフラグを立てやすい可能性があります。アカウントが制限された場合、失うのはサインアップした人々です。招待する相手には、それをはっきり伝えてください。利用規約とプライバシーポリシーはすでにそうしています。

## エージェントができること

| Tool | What it does |
| --- | --- |
| `list_chats` | Chats, most recent first. Filter by name or number. |
| `get_messages` | Read one chat. Page back or forward by date. |
| `search_messages` | Search across everything, or within one chat. Takes a list of queries and answers them in one pass. |
| `unanswered_chats` | Direct chats where the other person wrote last and you haven't replied. |
| `get_media` | Fetch the photo, voice note, video or document behind a message. |
| `transcribe_audio` | Voice notes to text, kept with the message. Only with a Workers AI binding. |
| `unnamed_chats` | Chats known only by phone number, busiest first, with the last thing the other person said. |
| `set_contact_names` | Save names for phone numbers, in any format. Names stick to the number, so they also show up in groups. |
| `sync_now` | Pull new messages right now. |
| `link_status` | Is it linked, when did it last pull, how much is stored. |
| `relink` | Unlink and start over. A human has to scan the new QR code. |

## チャットに名前を付ける

WhatsApp がこのサーバーに渡すのは、知っている名前だけです。残りは電話番号として現れます。サーバーが連絡先サービスにログインする（クラウドプロジェクト、同意画面、そして Google の場合はアプリ審査が必要になります）代わりに、その仕事はあなたのエージェントに渡されます。エージェントは通常、すでにあなたの連絡先へ届く手段を持っているからです。

“find names for my unnamed chats” と言ってください。エージェントは `unnamed_chats` を呼び、番号をあなたの連絡先と照合し、見つけたものを `set_contact_names` で保存します。全員は見つかりません: 名前のないチャットの大半は、見知らぬ人からの単一のメッセージです。

エージェントは自発的にこれへ誘導されます。サーバーの指示にそれが書かれていますし、すべての “no chat found” と “no matches” の結果にも書かれています。エージェントが名前で行き詰まるのがまさにその瞬間だからです。`link_status` も、名前のないチャットが何件あるかを伝えます。

---

# エージェントと、これを適応させる人へ

以下はすべて、コードを変更する人のためのものです。フォークで作業する AI エージェントを含みます。このファイルの冒頭は、デプロイメントの所有者のためのものです。

## 全体の形

```
MCP client ──OAuth──> Worker (src/index.ts)
                        ├─ /mcp ───────────> mcp.ts: tools, one fresh McpServer per request
                        └─ /, /setup, /authorize, /login, /auth/callback, /pair/*   (landing, sign-in, pairing UI)
                                   │ RPC: unlock(dek), then the call
                                   v
              WhatsAppStore (Durable Object, one instance per person)
                ├─ SQLite: sealed auth keys, messages, chats, contacts
                └─ Baileys socket, opened only during a session (pairing or pull)
                                   │ WebSocket
                                   v
                              WhatsApp servers
```

1人につき1つの Durable Object がすべてを保持します。その SQLite は Baileys の認証ストアであると同時にメッセージストアでもあります。オブジェクトの名前は、単一ユーザーモードでは `owner`、それ以外では Google アカウント id のハッシュです。そのため誰かのオブジェクトを見つけるのにディレクトリは要りません。Worker は KV 名前空間を除いてステートレスです: OAuth プロバイダのトークン、短命な “pending sign-in” レコード、ブラウザセッションが入ります。

## 鍵の移動経路

`vault.ts` は鍵に触れる唯一のコードです。まずそれを読んでください。

1. **サインアップまたは最初のサインイン。** `createAccount` がランダムな32バイトのデータキー（DEK）を作り、パスワードを（あるいはログインサービスの鍵については、それはすでにランダムなので全く伸長せず: `KEY_STRETCH`）PBKDF2 で伸長して鍵暗号化キーと認証キーを作り、DEK を前者でラップし、後者のハッシュを検証子として保存します。アカウントレコード（salt、ラウンド数、検証子、ラップされた DEK）はその人の Durable Object に入ります。パスワードなしでは役に立ちません。
2. **サインイン。** `openAccount` が検証子をチェックし、DEK をアンラップします。間違ったパスワードはオブジェクト内でスロットルされます（`noteLogin`）: 5回連続で失敗すると、待ち時間がどんどん長くなります。存在しないアカウントは、間違ったパスワードと同じ時間を費やします。ログインサービスではパスワードがありません: `signInWithLogin` がサービスでワンタイムコードを引き換え、サービスがその人の id と鍵を返し、アカウントを開くか作成します。
3. **運搬。** DEK は OAuth グラントの `props` に入り、`workers-oauth-provider` がそれを、各アクセス／リフレッシュトークンでラップされた鍵の下で暗号化します。ブラウザはセッションを受け取ります: ランダムなトークンが KV に保管され、DEK はそのトークンから導かれた鍵で封印されます。そのため KV 単独では開けません。ダッシュボードは、クッキーから発行される2つ目の30分トークンを使います。
4. **使用。** Worker から Durable Object へのすべての呼び出しは `unlockedStub()` で始まり、それが `unlock(dek)` を呼びます。オブジェクトは `Vault` を構築し、`meta` 内の封印されたカナリアと照合して（間違った鍵は拒否されます）、鍵はメモリ内にだけ保持します。オブジェクトが追い出されれば消えます。ディスクやログに書かれることは決してありません。
5. **封印。** `Vault.seal` はランダムな nonce と、その blob が何であるかを名指す `aad` ラベルを持つ AES-256-GCM で、ある種類を別の種類と偽ることはできません。`Vault.pid` は、jid を不透明で安定した id に変える HMAC です。

鍵をログに残したり、URL に入れたり、セッションより長生きする場所に保存したりしないでください。個人情報を読み取れる列に保持するテーブルを追加しないでください。

## ファイル

| File | Job |
| --- | --- |
| `src/index.ts` | Routes. OAuth provider wiring, sign-in, pairing endpoints, deleting an account, `/debug`. |
| `src/vault.ts` | Keys: password to account record, sealing and opening, pseudonymous ids, tokens that carry a key. |
| `src/auth.ts` | Accounts and sessions. Single-user mode or many-user mode, password sign-in and the login service, the KV-backed sessions that carry the key. |
| `src/limits.ts` | The mode (one person, many, not set up) and the per-account size caps: what is over, and whether to turn an account away or stop adding to it. |
| `src/registry.ts` | The seat counter behind `SIGNUP_LIMIT`, and the waitlist. |
| `src/notify.ts` | Emails the operator through the `ALERT_EMAIL` binding. |
| `src/brand.ts` | The logo as the Worker serves it: the SVG, the PNG icons and the social card, embedded so a deployment needs no static hosting. |
| `src/phone.ts` | Phone numbers in any format to WhatsApp jids. |
| `src/whatsapp-do.ts` | The Durable Object. Holds the account record, unlocks with a key, runs Baileys sessions, exposes RPC methods for the Worker. |
| `src/store.ts` | Schema, ingesting Baileys events into SQLite, every query, search, and the migration from the plaintext version. |
| `src/search-index.ts` | The keyed Bloom filters that let search skip blocks it can't match. |
| `src/auth-state.ts` | Baileys auth state backed by the DO's SQLite and sealed (replaces `useMultiFileAuthState`). |
| `src/mcp.ts` | The MCP tools, and the hint that points agents at the naming tools. |
| `src/pages.ts`, `src/landing.ts`, `src/privacy.ts`, `src/tos.ts`, `src/ui.ts` | All HTML. `ui.ts` has the shared design tokens. |
| `src/ws-shim.ts`, `src/lru-shim.ts`, `src/polyfills.ts` | Make Baileys run on workerd. See below. |
| `src/wa-version.ts`, `src/pull-outcome.ts` | Which WhatsApp Web version to announce, and whether a session counts as a pull. |
| `src/canary.ts` | The hourly check that WhatsApp still lets the server in. Needs the `17 * * * *` cron. |
| `scripts/vendor-bridge.mjs` | Extracts the wasm from Baileys' Rust bridge. Runs on `npm install`. |
| `scripts/pull-config.mjs` | Rebuilds `wrangler.local.jsonc` from the live Worker. |
| `Dockerfile`, `compose.yml`, `docker/entrypoint.sh` | Running it under `wrangler dev` on your own machine. |
| `local-export/` | A separate one-off script that dumps your history to JSON files with no server. Not part of the deployment. |

## セッションの仕組み

WhatsApp のトラフィックはすべて `whatsapp-do.ts` の `runSession()` の中で起こります。2種類あります:

- **ペアリング**（`startPairing`）。まだ認証情報がありません。Baileys が QR 文字列を発行し、それがメモリ内に保持され、`pairStatus()` で SVG にレンダリングされます。読み取りの後、WhatsApp はコード 515（再起動が必要）でソケットを閉じ、セッションは新しい認証情報で再接続します。履歴は `messaging-history.set` のチャンクとして `progress` パーセンテージとともに到着します。セッションは、WhatsApp が 100 パーセントを報告し、ストリームが数秒静かになったときに終了します。
- **取得（Pull）**（`pull`）。保存された認証情報で再接続します。WhatsApp は不在の間にキューに溜めたものを配信し、その後 `receivedPendingNotifications` を知らせます。セッションは数秒静かになった後に終了します。

呼び出し側は1つのセッションを共有します: 実行中に2回目の `pull()` を呼ぶと、同じ promise が返ります。

ペアリングセッションは、それを開始した HTTP リクエストより長生きします。`startPairing` は Durable Object のアラームを設定し、`alarm()` がセッションの promise を await します。オブジェクトを生かし続けるのは、実行中のアラームハンドラです。ペアリングページは見ているだけであり、閉じても取り込みは止まりません。

アイドル検出はデータイベント（`messaging-history.set`、`messages.upsert`）だけを数え、接続の雑談は数えません。すべてを数えるとセッションが永遠に開いたままになります。在席や連絡先の更新が止まることは決してないからです。

## データモデル

すべて Durable Object の SQLite（`store.ts`）の中です。“Sealed” は `Vault.seal` の blob を、“pid” は `Vault.pid` の id を意味します。

- `messages(chat, id, ts, from_me, sender, type, data)`、主キーは `(chat, id)`。`chat` と `sender` は pid。`data` は封印された `{ b: body, p: push name, s: sender jid }`。メディアは本文内のラベルです。編集はそれを書き換え、削除は `[deleted]` にします。
- `chats(cid, data)`、`contacts(cid, data)`、`custom_names(cid, data)`。`cid` は jid の pid で、封印されたレコードが jid と名前を保持します。表示名はメモリ内で解決され（`store.ts` の `nameOf`）、これらの小さなテーブルの復号済みスナップショットから得られます。スナップショットは変更されるたびに破棄されます: WhatsApp のチャット名、次に WhatsApp の連絡先名、次に保存された名前、次に WhatsApp の通知名、次にチャットで最後に見たプッシュ名、最後に番号、の順です。`custom_names` は `set_contact_names` が書くものです。
- `alias(cid, data)`。WhatsApp は匿名の `@lid` 識別子へ移行中です。これはそれらを電話番号 JID にマッピングし、`addAlias` が既存の行を電話番号の形に畳み込むため、1人の人間は1つのチャットになります。
- `auth(k, data)`。Baileys の認証情報とシグナルキー。キー名もハッシュ化されています。`session-<number>.0` が連絡先を名指すためです。
- `meta(k, v)`、平文: `last_pull`、`paired`、`tz`、ログインスロットリング、封印されたカナリア、`schema`、`search_index`。`account(k, v)` がアカウントレコードを保持します。
- `chat_stats(chat, n, last)`: 各チャットのメッセージ数と最新タイムスタンプ。`messages` へのトリガーで維持されるため、数える処理がスキャンすることは決してありません。`messages` への新しい書き込みはすべてこれを無料で得られます。`INSERT OR REPLACE` は使わないでください。replace は古い行を削除トリガーを実行せずに取り除いてしまうためです。
- `lid_senders(sender)`: マッピングされていない `@lid` で保存された送信者。`addAlias` は、ここにある lid のメッセージだけを書き換えます。
- `search_blocks(blk, chat, start, last, n, bloom)`: 検索フィルタ。下記参照。

新しい作業は `store.ts` に同じ形で置いてください: 名前や番号を必要とするクエリは、SQL ではなく、スナップショットから JavaScript で答えます。

## 暗号化されたメッセージの検索

データベースはメッセージ本文の中を見ることができません。封印されているためです。最初のバージョンは、すべての検索に履歴全体を復号し、新しい順に答えていました。それは機能しますが、検索のたびにすべてのメッセージを完全に読むコストがかかります。

今は各チャットのタイムラインが約128メッセージのブロックに切られます（`search-index.ts`）。各ブロックには Bloom フィルタがあります: 16,384 ビットで、ブロックに現れるすべての単語と、各単語の先頭1〜4文字について、それぞれ4ビットがセットされます。そのため `lunch*` が機能します。どの4ビットかは、その人のデータキーから導かれた鍵の下での、その単語の HMAC で決まります。したがって:

- 検索は単語を同じ方法でハッシュし、各ブロックのビットをチェックします。1ビットでもオフなら、その単語はそのブロックに確実に存在せず、そのブロックは決して読まれません。すべてのビットがオンなら、おそらく存在するため、そのブロックのメッセージが復号され、適切にマッチされます。フィルタは読むものを決めるだけです。マッチ自体は従来どおりの単語全体のマッチであるため、結果は完全なスキャンで得られるものと正確に同じです。テストはブルートフォースのスキャンと照合してそれをチェックします。
- ブロックは新しい順に読まれ、検索は、すべてのクエリが残りのものより新しい `limit` 件の一致を得た時点で止まります。珍しい単語は1件の一致あたり約1ブロックのコストです。どこにも現れない単語は、ブロックごとに1行のコストだけで、それ以外は何もかかりません。
- 鍵がなければ、フィルタはビットの何割かがセットされたビット配列です。それはブロックがおよそ何種類の異なる単語を持つかを明かしますが、それはすでに見えているメッセージの長さ以上のことはほとんど言いません。どの単語か、各単語が何回現れるか、2つのブロックが単語を共有しているかは明かしません。鍵を持つ者は、すでにメッセージを復号できます。
- ビットは追加されるだけです。編集は新しい単語を追加し、削除は古いものを残すため、フィルタは古くなることはあっても間違うことは決してありません: 古いビットは追加のブロック読み取りのコストがかかりますが、一致を取りこぼすことは決してありません。
- ブロックは、そのチャットをその `start` から次のブロックの `start` までカバーします。ライブメッセージは最新のブロックに入り、128件を保持するまで入り、その後新しいブロックが始まります。順序がずれて到着した履歴は、その時刻をカバーするブロックに入り、256件を超えて成長したブロックはそのメッセージから切り直されます。lid チャットが電話番号にマージされると、その番号のブロックが再構築されます。
- フィルタの更新は取り込みバッチ全体について収集され、触れたブロックごとに1回書かれます。メッセージごとには書かれません。

## お金がかかるもの

Durable Objects では、SQLite は読み取った行と書き込んだ行で課金され、書き込んだ行は読み取った行の約1000倍のコストがかかります。インデックス行も行として数えられます。したがって:

- `messages` に気軽にインデックスを追加しないでください。それはすべてのメッセージについて永遠にもう1行書くことになります。`lid_senders` が存在するのは、`sender` へのインデックスが、それで節約できるスキャンより高くついたためです。
- ホットパスで `messages` に対して数えたりグループ化したりしないでください。ステータスポーリング、`list_chats`、サイズチェックは以前そうしていて、100ユーザーでは請求の大半を占めていました。`chat_stats` を使ってください。
- 小さなテーブルへの書き込みはバッチ化してください。取り込みバッチごとにチャットやブロックにつき1回の書き込みは問題ありません。メッセージごとの書き込みは積み重なります。
- 読み取りは安いですが、リクエストのたびに大きな履歴を完全にスキャンするようになると、請求そのものになります。

取り込みは冪等です。履歴の再取り込みは不足分を挿入し、不足している送信者やプッシュ名を埋め、決して重複しません。それが再リンクを安全にしているものです。

平文バージョンのデータベースを開くと、`unlock()` が `migrateLegacy` を一度実行します: 古いテーブルをリネームし、新しいテーブルを作成し、すべてを封印してコピーし、古いテーブルを削除します。すべて1つのトランザクションの中です。

## 変更する前に知っておくべきこと

これらはすべて、見つけるのに実際の時間がかかったものです。Baileys の部分に触れる前に読んでください。

1. **Baileys は workerd で動くために3つのシムが必要です。**
   - `ws`: このパッケージは Node のソケットを必要とします。`ws-shim.ts` は Workers の WebSocket をラップします。WhatsApp がチェックする `Origin` ヘッダーを設定する唯一の方法であるため、`fetch()` と `Upgrade` ヘッダーで開きます。
   - `whatsapp-rust-bridge`: wasm を base64 として同梱し、実行時にコンパイルしますが、workerd はそれを禁止しています。`vendor-bridge.mjs` は wasm をファイルに書き出し、ローダーをパッチして `CompiledWasm` モジュールとしてインポートさせます。`vendor/` フォルダは生成物であり、コミットされません。
   - タイマー: Node のタイマーには `.unref()` があり、workerd のにはありません。`polyfills.ts` がそれを追加します。Worker と Durable Object の両モジュールで最初のインポートでなければなりません。
2. **`lru-cache` の autopurge が最初の取り込みを壊します。** Baileys は `ttlAutopurge: true` でキャッシュを作成し、それがエントリごとに1つの `setTimeout` を開始します。workerd はオブジェクトごとに10,000個の保留中タイマーを許可し、最初の履歴同期で `QuotaExceededError` によりそれを突破します。`lru-shim.ts` は autopurge をオフにします。期限切れのエントリは、アクセス時に遅延して依然として破棄されます。
3. **QR ペアリングでは `creds.registered` は決して設定されません。** そのフラグはモバイル登録フローのものです。「リンクされているか」は `creds.me?.id` です。
4. **履歴はリンクごとに一度だけ来ます。** 最初の取り込みが途中で失敗すると、その履歴は再リンクするまで失われます。実際の最初のリンクでテストせずに、取り込みコードへの変更を出荷しないでください。
5. **グループの送信者は2か所に現れます。** ライブメッセージには `key.participant` があります。履歴メッセージは `msg.participant` に置きます。両方を読んでください。
6. **Baileys は正確にピン留めし、最新に保ってください。** 各リリースは固定の WhatsApp Web バージョンを告知し、WhatsApp は予告なく古いものの受け入れを止めます: すべての接続が 405 で閉じます。`wa-version.ts` はその後、web.whatsapp.com が提供しているバージョンに切り替わります。`canary.ts` の毎時チェックは、それが起こり始めると運営者にメールします。
7. **デプロイは忙しい Durable Object を追い出しません。** アクティブなセッションを持つオブジェクトは、セッションが終わるまで古いコードを動かし続けます。マイグレーションでクラスをリネームしても追い出せませんでした。修正を出荷したのにオブジェクトがまだおかしな動作をする場合は、リクエストを送るのを止めて3〜5分待ってください。`/debug` を含むすべてのプローブはアイドルタイマーをリセットするため、古いオブジェクトをポーリングすると古いままになります。Baileys はソケットが閉じるときにインターバルタイマーもリークします。`whatsapp-do.ts` の `finish()` がそれらをクリアするため、オブジェクトはそもそもアイドルになれます。
8. **ログアウトは2ステップかかります。** `logout()` はまず接続して Baileys の `logout()` を呼び、デバイスがスマートフォンのリストから消え、その後ローカルの認証情報をクリアします。最初のステップが失敗するとデバッグイベントでその旨が伝えられ、ユーザーは手作業でデバイスを削除しなければなりません。
9. **WhatsApp は名前があるべき場所にプレースホルダを保存します。** 連絡先のないチャットは番号にちなんで名付けられ、ときにマスクされ（`+972∙∙∙∙∙∙∙20`）、チャット名と連絡先名に現れます。`store.ts` の `numberLike` はそれらを名前なしとして扱い、取り込みは保存を拒否します。その修正の前は、プレースホルダが本物の保存済み名より上位になっていました。
10. **`markOnlineOnConnect` を呼び出さないでください。** 意図的に false に設定されています。リンク済みデバイスをオンラインにすると、スマートフォンが通知を表示しなくなります。

## 設定

| Name | Kind | Purpose |
| --- | --- | --- |
| `OWNER_PASSWORD` | secret | Single-user mode: set it and the server is for one person. 12+ characters. The first sign-in creates the account. Leave it unset for many-user mode. |
| `OPEN_SIGNUP` | var, optional | `"true"` turns on many-user mode: Google sign-in through the login service. |
| `LOGIN_URL` | var, optional | The login service. Defaults to `https://login.finereli.com`. |
| `SIGNUP_LIMIT` | var, optional | Most accounts in many-user mode. Unset or `0`: no cap. |
| `MAX_MESSAGES`, `MAX_DB_MB` | var, optional | Most messages and storage in one account. Defaults in many-user mode: 250000 and 300. `0` means no cap. |
| `ALERT_EMAIL`, `ALERT_TO`, `ALERT_FROM` | send_email binding and vars, optional | Where to email the operator at every hundredth signup and when seats run low and run out. |
| `CONTACT_X` | var, optional | Your X handle, shown where people are told to get in touch. |
| `OPERATOR_NAME` | var, optional | Shown on the privacy page and terms as who runs this server. |
| `TIMEZONE` | var, optional | IANA zone for timestamps in single-user mode. Otherwise each account uses the zone of the browser it signed up from. |
| `DEFAULT_COUNTRY_CODE` | var, optional | Country code (digits, no plus), used when your agent saves a number written without one, e.g. `972`. |
| `PIN` | secret, optional | 32+ random characters. Enables the `/debug` routes via an `x-pin` header (or `x-debug-token`, for a proxy that injects credentials). Leave it unset to leave them off. |
| `OAUTH_KV` | binding | Token store for the OAuth provider and pending sign-ins. |
| `WA` | binding | The per-person Durable Object. |
| `REGISTRY` | binding | One Durable Object that counts accounts, so `SIGNUP_LIMIT` is a real cap. |

デプロイメント自身の値（ドメイン、KV id）は、gitignore された `wrangler.local.jsonc` に保持してください。`npm run deploy` はそれが存在すればそれを使います（なければ `wrangler.jsonc`）。`wrangler.jsonc` は他の人が出発点とするテンプレートです。

そのファイルを失った場合、あるいは新しいマシンからデプロイする場合は、`CLOUDFLARE_API_TOKEN=... node scripts/pull-config.mjs` がライブの Worker からそれを再構築します: vars、KV と Durable Object のバインディング、メール、カスタムドメイン、cron、制限。Cloudflare が報告しないものは `wrangler.jsonc` で補います。シークレットは Cloudflare に残り、名前でのみ一覧されます。ライブの Worker が `wrangler.jsonc` の記載より多くの Durable Object マイグレーションを適用している場合（かつて独自のステップを持つ設定からデプロイされたため）、スクリプトはリストをライブのタグまで空のプレースホルダステップで埋めます。それがないと wrangler はデプロイを拒否します。結果は `npx wrangler deploy -c wrangler.local.jsonc --dry-run` で確認してください。

## 適応させる

- **ツールを追加する。** `mcp.ts` に登録し、SQL は `store.ts` に置きます。読み取りツールはまず `fresh()` を呼ぶべきです。そうするつもりでない限り、ツールは読み取り専用に保ってください。失敗でエージェントが行き詰まる場合は、`NAME_HINT` が名前の不足に対してするように、ツール結果に次に試すべきことを書いてください。
- **サインインできる人を変更する。** `auth.ts` の `signIn` と `signInWithLogin` は、ログインをアイデンティティに変える唯一の場所です。追加するものは何であれデータキーを生成しなければならず、そのためシークレットから始まらなければなりません: その人だけが知るパスワードか、サービスがその人のために導出する鍵（そのサービスの管理者も導出できます）。
- **オプトインのバックグラウンド同期を提供する。** 今日は、誰もサインインしていないときには何も復号できないため、定期的な取得がありません。「同期し続ける」設定は、サーバーのシークレットでラップされたデータキーを保存できます。それはより弱いモードであり、そのようにラベル付けすべきです。既定にはしないでください。
- **パスワードを変更する方法を追加する。** `vault.ts` の `rewrap` が暗号処理を行い、Durable Object の `replaceAccount` が結果を保存します。まだ何もそれらを呼んでいません。
- **名前を埋める他の方法。** `{ jid, name }` の行を生成できるものは何でも `store.setCustomNames` を呼べます。CSV アップロード、CardDAV 取得、スケジュールジョブはすべて機能します。エージェント経由の方法が存在するのは、サーバーがそれらのいずれについても認証情報を必要としないようにするためです。
- **メッセージの送信。** 意図的に作られていません。追加する前に、よく考えてください。

## デバッグ

`PIN` が設定されていれば、`/debug` は JSON を返し、`x-pin: <PIN>` ヘッダーを必要とします。複数ユーザーのデプロイメントでは `?u=<user id>` を追加してください（id はオブジェクトの名前の元になるハッシュです。単一ユーザーモードでは何も要りません）。セッションのフェーズ、スマートフォンがリンクされているか、オブジェクトが現在鍵を持っているか、メッセージ数、セッションの最新イベント（接続の変化、履歴チャンクのサイズ、エラー）を表示します。メッセージの内容は表示しません。運営者には鍵がなく、それは意図的です。チャットを読んだり、SQL を実行したり、取得したりするルートはありません: それらには鍵が必要だからです。`POST /debug?u=canary` は毎時チェックをすぐに実行し、`&email=1` はテストアラートも送ります。

ローカル開発: `OWNER_PASSWORD=...`（12文字以上）を含む `.dev.vars` で `npm run dev`。独自の空のストレージを持つローカルの Durable Object が動くため、サインインフローを試し、本物の QR コードを見ることができます。ただしローカル開発からスマートフォンをリンクすると、2つ目のリンク済みデバイスができます。

スマートフォンなしでペアリング UI の状態をテストするには、モックした `/pair/status` でページを提供してください。ページが必要とするのは、その1つの JSON の形だけです: `paired`、`running`、`progress`、`qrSvg`、`messages`、`chats`。

## 変更の確認

1. `npm run typecheck`、その後 `npm test`。テストは本物の store、vault、認証状態を Node の組み込み SQLite（Node 22.13 以降）に対して実行します: 暗号処理、名前、検索（順序がずれて到着する数千メッセージのブルートフォーススキャンと照合）、実行中のカウント、平文バージョンからのマイグレーション、そしてデータベースのダンプの中にメッセージ、名前、番号のいずれも見つからないことのチェック。また、マイグレーションされていないデータベースで実行することで、そのチェック自体が失敗し得ることもチェックします。
2. SQL の型に触れるものは何でも、本物のランタイム内での実行も必要です。Node の SQLite は Durable Object のものではないためです（BLOB バインディング、カーソル、トランザクション内の DDL）。`store.ts` をインポートして `wrangler dev` の下で動く使い捨ての Durable Object で十分です。
3. デプロイし、サインインし、スマートフォンをリンクし、`link_status` を呼び、次に `list_chats`、次にヘブライ語や絵文字の多いチャットで `get_messages`、次に2〜3個のクエリを一度に `search_messages`。その後 `unnamed_chats`、1つの番号で `set_contact_names`、チャットにその名前が表示されることを確認します。
4. 取り込みに触れた場合は、再リンクし、保存されたメッセージ数が増えない（再取り込みは冪等）ことと、グループメッセージに本物の送信者名が表示されることを確認します。
5. データを保存するものに触れた場合は、SQLite をダンプし、その中に名前や番号がないか探してください。

## 既知のギャップ

- WhatsApp に名前がなく、保存もされていないチャットは電話番号として表示されます。名前を自動で更新するものは何もありません: エージェント（またはあなた）がしたときにのみ保存されます。
- WhatsApp がデバイスをログアウトさせていても、何も教えてくれません。`link_status` が、エージェントが次に尋ねたときにそれを表示します。
- パスワードを変更するものはまだありません（「適応させる」参照）。
- サインアップは `SIGNUP_LIMIT` だけで制限され、それ以外では制限されません。Google がメールを証明するため、独自の検証はありません。
- ログインサービスはマスターシークレットを保持します。それを失うと、ホストされたすべてのアカウントが読めなくなります。データベースと一緒に漏洩すると、すべてのアカウントが読めるようになります。
- 間違ったパスワードによるロックアウトはパスワードモードにのみ、アカウントごとに適用されます。そのため、所有者の設定を知る誰かが、所有者のサインインを最大1時間ロックアウトできてしまいます。すでに接続しているエージェントは動き続けます。
- 検索は珍しい単語では速く、一般的な単語では遅くなります。一般的な単語はそもそもほとんどのブロックに一致するためです。1文字のプレフィックス検索（`a*`）はほぼすべてを読みます。
- 編集と削除は、プロトコルメッセージとして到着したときに適用されます。その経路は本物に対してテストされていません。
- 実際の1つのアカウントに対してしか試されていません。

## ライセンス

MIT
