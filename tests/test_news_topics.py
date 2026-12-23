"""仅合成记录，不创建站点数据库，不访问新闻源。"""
import sqlite3
import unittest

from collector import db, news, queries
from collector.config import now_iso


class TopicTests(unittest.TestCase):
    def setUp(self):
        self.c = sqlite3.connect(":memory:")
        self.c.row_factory = sqlite3.Row
        self.c.execute("PRAGMA foreign_keys=ON")
        self.c.executescript(db.DDL)
        db.ensure_news_tables(self.c)
        self.addCleanup(self.c.close)

    def save(self, title, url, source="news_infoq", date=None):
        return news.save_items(
            self.c, [dict(title=title, url=url, category_default="infra",
                          published_at=date or now_iso())],
            source_key=source, source_name=source, matcher=[],
            rules=news.registry()["news"]["keyword_rules"])

    def test_no_feed_inference_or_substring(self):
        for title in ["OpenBSD 8.0 新特性", "Grab 通过安全策略应对 AI 生成代码变更",
                      "Cursory look into training a dog", "Cloudflare D1 吞吐",
                      "Tell HN: stop using Claude?", "探索大会在京举行"]:
            self.assertEqual(news.classify_topics(title, "企业在 100 台 GPU 上运行")[0], "other")
        self.assertEqual(news.classify_topics("Claude Code 3.0", ""), ["coding"])

    def test_two_feeds_one_url_two_topics(self):
        for src in ["news_infoq", "news_hn", "news_hn"]:
            self.save("DeepSeek V4 在昇腾上推理", "https://a.test/one?utm_source=" + src, src)
        for cats in (["models"], ["infra"], ["models", "infra"]):
            self.assertEqual(queries.news_count_for_categories(self.c, cats), 1)
            event, = queries.news_for_categories(self.c, cats)
            self.assertEqual(set(event["topics"]), {"models", "infra"})
            self.assertEqual([s["source_key"] for s in event["sources"]], ["news_infoq", "news_hn"])
            self.assertIn(event["category"], cats)
            self.assertEqual(len(queries.news_digests(self.c, 8, cats)[0]["items"]), 1)
        self.assertEqual(self.c.execute("SELECT count(*) FROM news_items").fetchone()[0], 1)

    def test_strict_headline_group_no_history_mutation(self):
        title = "DeepSeek V4 adds support for GPUs in new version 1.01"
        self.save(title, "https://a.test/one")
        self.save(title.lower(), "https://b.test/two", "news_mtp")
        self.save(title + " correction", "https://c.test/more", "news_mtp")
        self.c.execute("UPDATE news_items SET category='product'")
        groups = queries.news_for_categories(self.c, ["models", "infra"])
        self.assertEqual(sorted(len(g["sources"]) for g in groups), [1, 2])
        self.assertEqual(self.c.execute(
            "SELECT count(*) FROM news_items WHERE category='product'").fetchone()[0], 3)

    def test_future_and_unsafe_url(self):
        self.assertEqual(self.save("GPU", "https://a.test/one", date="2099-01-01T00:00:00Z"), (0, 1))
        self.assertEqual(self.save("GPU", "javascript:void(0)"), (0, 1))
        self.assertEqual(self.save("GPU", "https://a.test/one"), (1, 1))
