"""学习内容（/learn）加载、校验与 Markdown 链接改写测试。

不写 dist/、不联网；结构校验用临时目录，真实内容只做形状断言。
"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from jinja2 import Environment, FileSystemLoader

from collector import learn


class LearnContentTest(unittest.TestCase):
    def test_repository_content_loads(self) -> None:
        series = learn.load_all()
        self.assertTrue(series, "content/learn 下应至少有一个系列")
        ids = {s["id"] for s in series}
        self.assertIn("inference", ids)
        inference = next(s for s in series if s["id"] == "inference")
        self.assertEqual(inference["title"], "LLM 推理技术基础")
        self.assertTrue(inference["parts"])
        self.assertEqual(inference["total"], 68)
        systems = next(p for p in inference["parts"] if p["id"] == "systems")
        self.assertEqual(systems["chapters"][-1]["slug"], "serving-readiness")
        practice = next(p for p in inference["parts"] if p["id"] == "practice")
        self.assertEqual([a["slug"] for a in practice["chapters"]][1:6],
                         ["perf-benchmark-metrics", "ttft-diagnosis", "capacity-planning", "autokernel-4p4d-practice", "accuracy-eval-methods"])
        self.assertEqual(inference["parts"][-1]["chapters"][2]["slug"], "ascend-graph")
        self.assertEqual(inference["parts"][-1]["chapters"][1]["slug"], "ascend-token")
        self.assertEqual(len(inference["parts"]), 9)
        self.assertEqual(inference["parts"][-1]["chapters"][0]["slug"], "ascend-startup")
        self.assertGreaterEqual(inference["total"], inference["count"])
        planned = [c for p in inference["parts"] for c in p["chapters"] if c.get("planned")]
        self.assertEqual(planned, [])
        self.assertTrue(all(c.get("title") and c.get("url") is None for c in planned))

    def test_ak_practice(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        slug = "autokernel-4p4d-practice"
        fragment, _ = learn._render_markdown(
            articles[slug]["body"], "inference", slug, set(articles), set())
        html = learn._render_diagrams(fragment, env)
        for marker in ('id="ak-lab"', 'id="ak-title"', 'id="bench"', '1668.03849',
                       '1574.56343', '32713', '99.609', 'TILELANG_CACHE_ROOT'):
            self.assertIn(marker, html)

    def test_ttft_trace(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        slug = "ttft-diagnosis"
        fragment, _ = learn._render_markdown(
            articles[slug]["body"], "inference", slug, set(articles), set())
        html = learn._render_diagrams(fragment, env)
        self.assertEqual(html.count('id="tt-lab"'), 1)
        for marker in ('id="trace"', 'id="fetch"', 'completed_waiting', '0.390625'):
            self.assertIn(marker, html)
        self.assertNotIn("language-learn-diagram", html)
        self.assertEqual(learn._render_diagrams(html, env), html)

    def test_introduction_article(self) -> None:
        series = learn.load_all()
        articles = {a["slug"]: a for s in series for a in s["articles"]}
        self.assertIn("introduction", articles)
        art = articles["introduction"]
        self.assertEqual(art["title"], "导读")
        self.assertEqual(art["url"], "/learn/inference/introduction")
        self.assertTrue(art["one_liner"])
        self.assertGreaterEqual(art["read_time"], 1)

    def test_introduction_diagram_is_static_and_unknown_markers_stay_text(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        fragment, _ = learn._render_markdown(
            articles["introduction"]["body"], "inference", "introduction", set(articles), set())
        rendered = learn._render_diagrams(fragment, env)
        self.assertIn('<figure class="learn-stack"', rendered)
        self.assertIn("openEuler", rendered)
        self.assertNotIn("language-mermaid", rendered)
        self.assertNotIn("language-learn-diagram", rendered)
        diagram = rendered.split('<figure class="learn-stack"', 1)[1].split('</figure>', 1)[0]
        self.assertNotIn('<a ', diagram)
        self.assertIn('模型定义与资源', diagram)
        self.assertEqual(rendered.count('class="learn-contact"'), 3)
        self.assertIn('href="mailto:daidaicurry@foxmail.com"', rendered)
        unknown, _ = learn._render_markdown(
            '```learn-diagram\n../../secret\n```\n\n<script>alert(1)</script>',
            "inference", "introduction", set(), set())
        self.assertEqual(learn._render_diagrams(unknown, env), unknown)
        self.assertNotIn("<script>", unknown)

    def test_linear_diagrams_render_without_scripts_or_runtime_layout(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        fragment, _ = learn._render_markdown(
            articles["linear-algebra"]["body"], "inference", "linear-algebra", set(articles), set())
        rendered = learn._render_diagrams(fragment, env)
        self.assertEqual(rendered.count('<figure class="learn-math"'), 3)
        self.assertNotIn("language-learn-diagram", rendered)
        self.assertNotIn("<script", rendered)
        self.assertIn("language-math", rendered)
        self.assertIn(r"(m \times n)", rendered)
        self.assertIn("第 1 列：1 × 1 + 2 × 2 = 5", rendered)
        self.assertIn('data-math-weight', rendered)
        self.assertIn('data-math-output', rendered)
        self.assertIn('aria-label="拼接得到输出 5、2、0"', rendered)
        self.assertIn('aria-label="求和得到输出 5、2、0"', rendered)
        self.assertIn('aria-label="O，三行 query、两列输出特征，高亮 o11"', rendered)
        self.assertIn("q₃₁", rendered)
        self.assertIn("h₃₃", rendered)
        self.assertIn("k₃ ↔ v₃", rendered)
        self.assertEqual(learn._render_diagrams(rendered, env), rendered)

    def test_tensor_diagrams_render_without_scripts_or_runtime_layout(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        body = articles["tensor-layout"]["body"]
        self.assertNotIn("### 自测", body)
        self.assertNotIn("### 答案与提示", body)
        fragment, _ = learn._render_markdown(
            body, "inference", "tensor-layout", set(articles), set())
        rendered = learn._render_diagrams(fragment, env)
        self.assertEqual(rendered.count('<figure class="learn-math '), 6)
        self.assertNotIn("language-learn-diagram", rendered)
        self.assertNotIn("<script", rendered)
        self.assertIn('data-tensor-diagram="packing"', rendered)
        self.assertIn('data-tensor-diagram="slice_split"', rendered)
        self.assertIn('data-tensor-diagram="expand_bcast"', rendered)
        self.assertIn('data-tensor-diagram="heads"', rendered)
        self.assertIn('data-tensor-diagram="storage"', rendered)
        self.assertIn('data-tensor-diagram="ops"', rendered)
        self.assertIn("T[0, 1] → offset(0) + 0×1 + 1×3 = storage #1[3]", rendered)
        self.assertEqual(learn._render_diagrams(rendered, env), rendered)

    def test_math_volume_overhauled_diagrams_and_no_self_check(self) -> None:
        articles = {a["slug"]: a for s in learn.load_all() for a in s["articles"]}
        self.assertNotIn("information-theory", articles)
        env = Environment(loader=FileSystemLoader(learn.ROOT / "templates"), autoescape=True)
        expectations = [
            ("probability", 3, ['data-prob-diagram="pipeline"', 'data-prob-diagram="sampling"', 'data-prob-diagram="speculative"']),
            ("numeric-formats", 3, ['data-num-diagram="bits"', 'data-num-diagram="quant"', 'data-num-diagram="schemes"']),
            ("hardware-basics", 2, ['data-hw-diagram="pipeline"', 'data-hw-diagram="hierarchy"']),
            ("inference-stack", 3, ['data-stack-diagram="ecosystem"', 'data-stack-diagram="gpu"', 'data-stack-diagram="exec"']),
            ("architecture-intro", 2, ['data-arch-diagram="flow"', 'data-arch-diagram="skeleton"']),
            ("tokenizer", 2, ['data-arch1-diagram="tok_template"', 'data-arch1-diagram="tok_bpe"']),
            ("embedding", 2, ['data-arch1-diagram="emb_engram"', 'data-arch1-diagram="emb_vocab_tp"']),
            ("positional-encoding", 2, ['data-arch1-diagram="rope_rot"', 'data-arch1-diagram="rope_extrap"']),
            ("attention-variants", 2, ['data-arch2-diagram="attn_kv"', 'data-arch2-diagram="attn_mla"']),
            ("ffn-norm", 2, ['data-arch2-diagram="ffn_act"', 'data-arch2-diagram="ffn_norm"']),
            ("moe", 2, ['data-arch2-diagram="moe_route"', 'data-arch2-diagram="moe_engram"']),
            ("long-context-structure", 2, ['data-arch2-diagram="lc_sparse"', 'data-arch2-diagram="lc_cost"']),
            ("model-families-intro", 1, ['data-fam-arch="vendors"']),
            ("glm-5-and-53", 0, ['id="glm-lab"', '/glm-5#glm-lab', '/glm-53#glm-lab']),
            ("glm-5", 2, ['id="glm-overview"', 'id="glm-detail"', 'data-fam-model="glm5"', 'data-budget-probe']),
            ("glm-53", 2, ['id="glm-overview"', 'id="glm-detail"', 'data-fam-model="glm53"', 'data-value="0"']),
            ("glm-53-flash", 1, ['data-fam-model="glm53f"']),
            ("glm-54", 2, ['id="glm54-overview"', 'id="glm54-loop"', 'data-unit="28"', 'data-fam-model="glm54"']),
            ("deepseek-v4", 0, ['id="v4pro-cache"', 'id="v4flash-cache"', '/deepseek-v4-pro#v4pro-cache', '/deepseek-v4-flash#v4flash-cache']),
            ("deepseek-v4-pro", 1, ['data-fam-model="v4pro"', 'id="v4pro-cache"']),
            ("deepseek-v4-flash", 1, ['data-fam-model="v4flash"', 'id="v4flash-cache"']),
            ("deepseek-v41-flash", 3, ['data-fam-macro="ds-v41"', 'data-fam-model="v41flash"', 'data-fam-budget="ds-v41"']),
            ("hunyuan-hy4-preview", 1, ['data-fam-model="hy4p"']),
            ("hunyuan-hy4-flash", 1, ['data-fam-model="hy4f"']),
            ("qwen-family", 0, ['id="q35-state"', '/qwen35-397b-a17b#q35-state', '/qwen38-flash-next#q38-block']),
            ("qwen35-397b-a17b", 1, ['data-fam-model="qwen35"', 'id="q35-state"']),
            ("qwen38-flash-next", 1, ['data-fam-model="qwen38"']),
            ("minimax-family", 0, ['id="m3-blocks"', '/minimax-m3#m3-blocks']),
            ("minimax-m1", 0, ['id="mm-sheet"', 'id="m1-state"']),
            ("minimax-m25", 0, ['id="mm-sheet"', 'id="m25-heads"']),
            ("minimax-m3", 1, ['data-fam-model="m3"', 'id="m3-blocks"']),
            ("minimax-m31-flash", 0, ['id="mm-sheet"', 'id="m31-prefix"']),
            ("request-lifecycle", 1, ['data-theory-diagram="stages"']),
            ("cost-model", 1, ['data-theory-lab="roofline"']),
            ("kv-cache-basics", 1, ['data-theory-lab="memory"']),
            ("sharding-theory", 1, ['data-theory-diagram="sharding"']),
            ("system-intro", 1, ['data-sys-diagram="overview"']),
            ("framework-lifecycle", 1, ['data-sys-diagram="vllm_arch"']),
            ("model-runner-v2", 1, ['data-sys-diagram="mrv2"']),
            ("batching-scheduling", 1, ['data-sys-diagram="batching"', 'id="prefix-routing"', 'id="route-lab"', 'id="resume-kv"']),
            ("kv-memory-management", 1, ['data-sys-diagram="paged_kv"']),
            ("parallel-communication", 1, ['data-sys-diagram="parallel"']),
            ("long-context-serving", 1, ['data-sys-diagram="long_ctx"']),
            ("quantization-memory", 1, ['data-sys-diagram="quant_sys"', 'id="smoothquant"', 'id="sq-lab"', 'id="va-w8a8"']),
            ("speculative-decoding", 1, ['data-sys-diagram="spec_decode"']),
            ("compilation-execution", 1, ['data-sys-diagram="graph_compile"']),
            ("operator-dispatch-and-fusion", 1, ['data-op-diagram="dispatch"']),
            ("elementwise-norm-position-ops", 1, ['data-op-diagram="elem_fuse"']),
            ("dense-and-quantized-gemm", 1, ['data-op-diagram="gemm_quant"']),
            ("paged-attention-and-kv-ops", 1, ['data-op-diagram="paged_attn"']),
            ("mla-sparse-and-linear-attn-ops", 1, ['data-op-diagram="modern_seq"']),
            ("moe-execution-and-grouped-gemm", 1, ['data-op-diagram="moe_pipeline"']),
            ("comm-and-sampling-ops", 1, ['data-op-diagram="comm_sample"']),
            ("eval-intro", 1, ['data-eval-diagram="overview"']),
            ("perf-benchmark-metrics", 1, ['data-eval-diagram="perf"']),
            ("accuracy-eval-methods", 1, ['data-eval-diagram="acc"']),
            ("mainstream-datasets", 1, ['data-eval-diagram="datasets"']),
        ]
        for slug, fig_count, markers in expectations:
            body = articles[slug]["body"]
            self.assertNotIn("## 自测", body)
            self.assertNotIn("### 自测", body)
            fragment, _ = learn._render_markdown(body, "inference", slug, set(articles), set())
            rendered = learn._render_diagrams(fragment, env)
            self.assertEqual(rendered.count('<figure class="learn-math '), fig_count, slug)
            self.assertNotIn("language-learn-diagram", rendered)
            self.assertNotIn("<script", rendered)
            for m in markers:
                self.assertIn(m, rendered)
            self.assertEqual(learn._render_diagrams(rendered, env), rendered)

    def test_knowledge_base_article(self) -> None:
        series = learn.load_all()
        articles = {a["slug"]: a for s in series for a in s["articles"]}
        self.assertIn("knowledge-base-method", articles)
        art = articles["knowledge-base-method"]
        self.assertEqual(art["title"], "知识库核心思路")
        self.assertEqual(art["type"], "map")
        self.assertEqual(art["prereq"], ["introduction"])
        self.assertEqual(art["url"], "/learn/inference/knowledge-base-method")

    def test_relative_links_assets_and_kb_links_are_rewritten(self) -> None:
        fragment, toc = learn._render_markdown(
            "# T\n\n[Next](request-lifecycle.md)\n\n![x](assets/01.svg)\n\n"
            "[Note](../knowledge/infra/x.md)\n\n## 小节\n",
            "inference", "introduction", {"request-lifecycle"},
            {"knowledge/infra/x.md"})
        self.assertIn("/learn/inference/request-lifecycle", fragment)
        self.assertIn("/learn/inference/assets/01.svg", fragment)
        self.assertIn("/knowledge/notes/knowledge/infra/x.html", fragment)
        self.assertIn('loading="lazy"', fragment)
        self.assertIn('href="#小节"', toc)

    def test_one_liner_over_limit_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            series_dir = root / "x"
            series_dir.mkdir()
            (series_dir / "series.yaml").write_text(
                "id: x\nparts:\n  - id: p\n    title: P\n    chapters: [a]\n",
                encoding="utf-8")
            (series_dir / "a.md").write_text(
                "---\ntitle: A\ntype: guide\ndomain: inference\n"
                "status: draft\none_liner: \"" + "x" * 61 + "\"\n---\n\n# A\n",
                encoding="utf-8")
            with patch.object(learn, "LEARN_DIR", root):
                with self.assertRaisesRegex(learn.LearnError, "one_liner"):
                    learn.load_all()

    def test_orphan_article_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            series_dir = root / "x"
            series_dir.mkdir()
            (series_dir / "series.yaml").write_text(
                "id: x\nparts:\n  - id: p\n    title: P\n    chapters: [a]\n",
                encoding="utf-8")
            for slug in ("a", "b"):
                (series_dir / f"{slug}.md").write_text(
                    f"---\ntitle: {slug}\ntype: guide\ndomain: inference\n"
                    "status: draft\none_liner: ok\n---\n\n# " + slug + "\n",
                    encoding="utf-8")
            with patch.object(learn, "LEARN_DIR", root):
                with self.assertRaisesRegex(learn.LearnError, "未在 series.yaml"):
                    learn.load_all()

    def test_prereq_must_be_earlier(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            series_dir = root / "x"
            series_dir.mkdir()
            (series_dir / "series.yaml").write_text(
                "id: x\nparts:\n  - id: p\n    title: P\n    chapters: [a, b]\n",
                encoding="utf-8")
            (series_dir / "a.md").write_text(
                "---\ntitle: a\ntype: guide\ndomain: inference\nstatus: draft\n"
                "one_liner: ok\nprereq: [b]\n---\n\n# a\n", encoding="utf-8")
            (series_dir / "b.md").write_text(
                "---\ntitle: b\ntype: guide\ndomain: inference\nstatus: draft\n"
                "one_liner: ok\n---\n\n# b\n", encoding="utf-8")
            with patch.object(learn, "LEARN_DIR", root):
                with self.assertRaisesRegex(learn.LearnError, "prereq"):
                    learn.load_all()


if __name__ == "__main__":
    unittest.main()
