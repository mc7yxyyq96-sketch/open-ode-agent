"""Check the demonstration rates without contacting a model or live service."""

import unittest

from api.main import quote


class QuoteTests(unittest.TestCase):
    def test_single_setup_charge(self):
        self.assertEqual(quote(12), {"count": 12, "setup": 8000, "work": 11400, "total": 19400})

    def test_medium_batch(self):
        self.assertEqual(quote(24)["total"], 30800)

    def test_large_batch(self):
        self.assertEqual(quote(48)["total"], 53600)


if __name__ == "__main__":
    unittest.main()
