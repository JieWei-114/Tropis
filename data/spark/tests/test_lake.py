"""python -m unittest discover data/spark/tests"""

import os
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
from lake import EMAIL, MASK, person_key  # noqa: E402


class PersonKeyTest(unittest.TestCase):
    @mock.patch.dict(os.environ, LAKE_PERSON_KEY="a-key-for-tests-of-32-characters")
    def test_makes_the_same_key_as_the_flink_jobs(self):
        # The same vectors as PersonKeyTest.java: both write to one table.
        self.assertEqual(person_key("acme", "u-1"), "8616ad0fef27a45fba52d34ba00a044d3be2b63c4569e04b22177a893fcb559c")
        self.assertEqual(
            person_key("t\u00e9nant", "\u7528\u6237"), "0ed24e555e9e316a02b312f5886f120ae0cdac3fa18bbde72b6f1519881f70a3"
        )
        self.assertIsNone(person_key("acme", ""))

    @mock.patch.dict(os.environ, LAKE_PERSON_KEY="short")
    def test_refuses_a_key_that_can_be_guessed(self):
        with self.assertRaises(ValueError):
            person_key("acme", "u-1")


class EmailTest(unittest.TestCase):
    def test_masks_an_address_in_printed_json_and_leaves_the_json_whole(self):
        # Python wants a look-behind of one width; Java, which runs EMAIL, does not.
        rest = EMAIL.removeprefix(r"(?<!\\(?:u[0-9a-fA-F]{0,3})?)")
        self.assertNotEqual(rest, EMAIL)
        pattern = r"(?<!\\)(?<!\\u)(?<!\\u.)(?<!\\u..)(?<!\\u...)" + rest
        for text, masked in {
            r'{"q":"ada@example.com, bob%40example.co.uk"}': r'{"q":"[email], [email]"}',
            r'{"q":"a line\nada@example.com"}': r'{"q":"a line\n[email]"}',
            r'{"q":"\u00e9ada@example.com"}': r'{"q":"\u00e9[email]"}',
            "/npm/react@18.2.0/index.js": "/npm/react@18.2.0/index.js",
        }.items():
            self.assertEqual(re.sub(pattern, MASK, text), masked)


if __name__ == "__main__":
    unittest.main()
