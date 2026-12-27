# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
import tempfile
import unittest

from py_modules.handheld import detect


class DetectionTests(unittest.TestCase):
    def profile(self, vendor, product, board=""):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name,value in (("sys_vendor",vendor), ("product_name",product), ("board_name",board)):
                (root/name).write_text(value+"\n")
            return detect(root)

    def test_lenovo_variants(self):
        for key, products, name in (
            ("go", ["83E1"], "Legion Go"),
            ("go2", ["83N0", "83N1"], "Legion Go 2"),
            ("gos", ["83L3", "83N6", "83Q2", "83Q3"], "Legion Go S"),
        ):
            for product in products:
                with self.subTest(product=product):
                    p = self.profile("LENOVO", product)
                    self.assertEqual((p.key, p.name, p.composite), (key, name, "Lenovo "+name))
                    self.assertEqual(p.touchpad, key != "gos")

    def test_ally_uses_board(self):
        for board, key, name in [("RC71L", "ally", "ROG Ally"), ("RC72LA", "allyx", "ROG Ally X")]:
            p = self.profile("ASUSTeK COMPUTER INC.", "ROG handheld", board)
            self.assertEqual((p.key,p.name,p.composite), (key,name,"ASUS "+name))
            self.assertFalse(p.touchpad)

    def test_decks_differ_but_share_composite(self):
        for product, panel in ((" Jupiter ", "LCD"), ("galileo","OLED")):
            p = self.profile("Valve", product)
            self.assertEqual((p.key, p.name, p.composite), ("deck", "Steam Deck "+panel,"Steam Deck"))

    def test_unknown_host_and_misleading_names(self):
        for vendor, product, board in [
                ("Valve", "Fremont", "RC71L"), ("LENOVO", "Legion Go 2", ""),
                ("ASUSTeK COMPUTER INC.", "RC71L", "RC73XA"), ("Other", "83N0", "RC72LA"),
                ("LENOVO", "83N00", ""), ("", "", "")]:
            self.assertIsNone(self.profile(vendor, product, board))
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(detect(Path(tmp)))
