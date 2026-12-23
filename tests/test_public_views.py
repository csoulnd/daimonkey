from unittest import TestCase
from collector.public_views import board, public_meta


class PublicViews(TestCase):
    def test_table_order_and_date(self):
        page = ('<span class="asof">榜单快照 2026-11-20</span><time>2026-12-23</time>'
                '<table class="tbl board-table cols-6"><tbody><tr><td>1</td>'
                '<td><a href="/product/a">A &amp; B</a></td><td>Vendor</td>'
                '<td><span><a href="/raw/1">120</a><i class="src">src</i></span></td></tr></tbody></table>')
        date, size, rows = board(page)
        self.assertEqual((date, size, rows[0]['value'], rows[0]['name']), ('2026-11-20', 1, '120', 'A & B'))
        with self.assertRaises(ValueError):
            board(page.replace('/product/a', 'https://outside.test'))
        with self.assertRaises(ValueError):
            board(page.replace('asof', 'other'))

    def test_public_fields(self):
        m = public_meta(dict(sources=[dict(notes='internal', rate_limit='old', failure_count=3)],
                             last_run=dict(error_summary='internal')))
        self.assertNotIn('internal', str(m))
        self.assertEqual(m['sources'][0]['failure_count'], 3)
