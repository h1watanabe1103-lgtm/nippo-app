# 社内日報・業務計画システム

Next.js 16、TypeScript、SQLite（sql.js）で作成した社内向け日報アプリです。

## 起動方法

```powershell
npm install
npm run dev
```

ブラウザで http://localhost:3000 を開き、「新規日報作成」から入力します。

## プルリク①の内容

- 日報・作業行のTypeScript型を先に定義
- 日付、社員、作業行、所感を入力する画面
- 作業行の追加・削除
- 必須、開始＜終了、15分単位、8:00〜20:00、時間重複の入力チェック
- 作業時間計、早出・残業、遅・早・外時間、正味時間、アイドル時間の自動計算
- POST /api/reports からSQLiteへ保存
- SQLをAPI内に直接記述し、プレースホルダーで値を渡す
- トランザクションで日報本体と作業明細をまとめて登録

## 保存処理の流れ

1. 入力画面がPOST /api/reportsへJSONを送信します。
2. APIがJSONの型と入力ルールを確認します。
3. usersテーブルに社員IDがあるか確認します。
4. daily_reportsへ日報の基本情報をINSERTします。
5. report_itemsへ作業行をINSERTします。
6. 全件成功したらCOMMITし、saveDb()でnippo.dbへ保存します。
7. 途中で失敗した場合はROLLBACKします。

## SQLの例

```sql
SELECT id FROM users WHERE id = ?;
SELECT id FROM daily_reports WHERE user_id = ? AND target_date = ?;

INSERT INTO daily_reports
  (user_id, target_date, reflection, late_early_out_minutes)
VALUES (?, ?, ?, ?);

INSERT INTO report_items
  (daily_report_id, start_time, end_time, category, content, deliverable, issue_and_action, sort_order)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);
```

SQLの値を文字列連結せず、?にバインドすることでSQLインジェクションを防ぎます。

## 時間計算の前提

早出・残業の基準は仮に9:00〜17:30としています。遅刻・早退・外出時間は作業行だけでは判断できないため、分数を入力します。運用ルールが決まったらこの基準を変更してください。

## セルフレビュー

確認項目と結果は [docs/PR1_SELF_REVIEW.md](docs/PR1_SELF_REVIEW.md) を参照してください。


## プルリク②：業務計画書

- `/plans` から提出日・氏名・KPI・時間帯別の計画を入力
- 時間帯は9:00〜12:30、13:15〜15:15、15:30〜18:00の3区分
- 各時間帯の行数は最大6行
- 前日の計画を読み込み、翌日の計画として複製
- `POST /api/plans` から `daily_reports` と `plan_items` に保存
- 所要時間の合計と時間帯別の小計を表示
- 印刷時は「実績工数」「完了有無」を空欄で出力し、紙に手書きできるようにする
- KPI列は既存DBへの追加マイグレーションで対応し、既存の日報データは保持する
- セルフレビュー表は [docs/PR2_SELF_REVIEW.md](docs/PR2_SELF_REVIEW.md) を参照
