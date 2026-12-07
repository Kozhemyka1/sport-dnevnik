import json
import unittest
from pathlib import Path

import main


class ImportNormalizationTests(unittest.TestCase):
    def test_headings_from_original_docx(self):
        source = "Неделя 1. техника и втягивание\nД1 — Низ тела + мощность\nГоблет-присед | 3 × 8\nНеделя 2. рост веса\nД2 — Верх\nЖим | 3 × 10"
        text = main.normalize_source_text(source)
        self.assertIn("Неделя 1 — техника и втягивание", text)
        self.assertIn("День 1 — Низ тела + мощность", text)
        chunks, _ = main.split_weeks(text)
        self.assertEqual(2, len(chunks))

    def test_amrap_is_expanded_before_model(self):
        source = "E. Меткон | AMRAP 8 мин: 10 KB swing (20 кг), 10 step-up, 8 burpee | 8 мин | по необходимости"
        text = main.normalize_source_text(source)
        lines = text.splitlines()
        self.assertEqual(3, len(lines))
        self.assertIn("KB swing | 10 повторов за круг · 20 кг", lines[0])
        self.assertIn("step-up | 10 повторов за круг", lines[1])
        self.assertIn("burpee | 8 повторов за круг", lines[2])
        self.assertTrue(all("AMRAP 8 мин" in line for line in lines))

    def test_amrap_is_expanded_even_after_clumped_model_answer(self):
        day = main.normalize_day({
            "title": "День 1",
            "blocks": [{
                "t": "E. Меткон",
                "items": [{
                    "n": "AMRAP 8 мин: 10 KB swing (20 кг), 10 step-up, 8 burpee",
                    "s": "8 мин · отдых по необходимости",
                    "w": True,
                }],
            }],
        }, "d1")
        block = day["blocks"][0]
        self.assertEqual(["KB swing", "step-up", "burpee"], [x["n"] for x in block["items"]])
        self.assertIn("AMRAP 8 мин", block["t"])
        self.assertIn("20 кг", block["items"][0]["s"])
        self.assertFalse(block["items"][2]["w"])

    def test_prepared_flowboard_docx_has_four_weeks_and_sixteen_days(self):
        path = Path(__file__).resolve().parents[2] / "Программа_4_недели_флоуборд_для_импорта.docx"
        if not path.exists():
            self.skipTest("Файл примера не находится в рабочей папке")
        text = main.normalize_source_text(main.docx_to_text(path.read_bytes()))
        chunks, _ = main.split_weeks(text)
        self.assertEqual(4, len(chunks))
        self.assertEqual([4, 4, 4, 4], [len(main.split_days(chunk)[1]) for chunk in chunks])
        self.assertIn("KB swing | 10 повторов за круг · 20 кг", text)
        self.assertNotIn("AMRAP 8 мин: 10 KB swing", text)


class ImportEndpointTests(unittest.TestCase):
    def test_endpoint_normalizes_source_and_model_result(self):
        from fastapi.testclient import TestClient

        main.create_user("importtest", "test123")
        captured = []

        async def fake_parse_week(text):
            captured.append(text)
            return json.dumps({"weeks": [{"theme": "Неделя 1 — Тест", "days": {"d1": {
                "title": "День 1 — Низ тела",
                "blocks": [{"t": "E. Меткон", "items": [{
                    "n": "AMRAP 8 мин: 10 KB swing (20 кг), 10 step-up, 8 burpee",
                    "s": "8 мин", "w": True,
                }]}],
            }}}]})

        old_parse, old_key = main.groq_parse_weeks, main.GROQ_API_KEY
        main.groq_parse_weeks, main.GROQ_API_KEY = fake_parse_week, "test"
        try:
            with TestClient(main.app) as client:
                token = client.post("/api/login", json={"login": "importtest", "password": "test123"}).json()["token"]
                response = client.post(
                    "/api/import-program",
                    content="Неделя 1. тест\nД1 — Низ тела\nAMRAP 8 мин: 10 KB swing (20 кг), 10 step-up, 8 burpee",
                    headers={"authorization": "Bearer " + token, "x-filename": "program.txt"},
                )
        finally:
            main.groq_parse_weeks, main.GROQ_API_KEY = old_parse, old_key

        self.assertEqual(200, response.status_code, response.text)
        self.assertTrue(captured[0].startswith("Неделя 1 — тест"))
        self.assertIn("День 1 — Низ тела", captured[0])
        items = response.json()["program"][0]["days"]["d1"]["blocks"][0]["items"]
        self.assertEqual(["KB swing", "step-up", "burpee"], [item["n"] for item in items])


if __name__ == "__main__":
    unittest.main()
