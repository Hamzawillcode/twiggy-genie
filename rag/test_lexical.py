import unittest

from rag.lexical import LexicalIndex


class KeywordSearch(unittest.TestCase):
    def setUp(self):
        self.docs = [
            dict(base="Lemon Rice", cuisine="South Indian", text="Rice cooked with citrus and mustard"),
            dict(base="Rice Bowl", cuisine="Fusion", text="Bowl of rice with herbs and lemon"),
            dict(base="Pepper Soup", cuisine="Fusion", text="Warm soup with herbs"),
        ]
        self.index = LexicalIndex(self.docs)

    def test_name_over_description(self):
        first, second, third = self.index.scores(" LÉMON-rice! ")
        self.assertEqual(first, 1)
        self.assertGreater(first, second)
        self.assertGreater(second, third)
        self.assertEqual(third, 0)

    def test_require_a_single_matching_dish(self):
        self.assertFalse(self.index.compatible("pepper rice",self.docs[0]))
        self.assertFalse(self.index.compatible("lemon pudding",self.docs[0]))
        self.assertTrue(self.index.compatible("lemon rice",self.docs[0]))
        self.assertTrue(self.index.compatible("peppaar soup",self.docs[2]))

    def test_no_hits(self):
        for query in ("", "the", "!!!", "astronaut", "D0456", "ice"):
            self.assertEqual(self.index.scores(query), [0, 0, 0])
        self.assertEqual(LexicalIndex([]).scores("Soup"), [])

    def test_typos(self):
        for query in ("leomn rice", "lemmon rice", "lemo rice", "lemom rice", "lemons rice"):
            score = self.index.scores(query)[0]
            self.assertGreaterEqual(score, .8, query)
            self.assertLess(score, 1)

    def test_description_and_coverage(self):
        self.assertGreater(self.index.scores("warm soup")[2], self.index.scores("warm spacecraft")[2])
        self.assertGreater(self.index.scores("south indian")[0], 0)
        self.assertLess(self.index.scores("mustard spaceship")[0], .35)

    def test_ambiguous_correction_does_not_guess(self):
        docs = [dict(base=t, cuisine="", text=t) for t in ("Cake", "Bake")]
        self.assertEqual(LexicalIndex(docs).scores("lake"), [0, 0])

    def test_order_and_repetition(self):
        reverse = LexicalIndex(self.docs[::-1])
        scores = self.index.scores("rice")
        self.assertEqual(scores, self.index.scores("rice rice rice"))
        self.assertEqual(scores, reverse.scores("rice")[::-1])
        self.assertGreater(scores[0], scores[2])


if __name__ == "__main__":
    unittest.main()
