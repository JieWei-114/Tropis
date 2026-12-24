"""python -m unittest discover data/spark/tests"""

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
from lake import person_key  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
