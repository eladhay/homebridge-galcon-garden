"""Synthetic, isolated tests for the offline program comparison."""

import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location(
    "compare_program", Path(__file__).with_name("compare_program.py")
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
compare_program = module.compare_program


class CompareProgramTests(unittest.TestCase):
    def test_unchanged(self):
        original = bytes(range(20))
        result = compare_program(original, original, bytes(bytearray(original)))
        self.assertEqual(result, ("unchanged", True, (), (), False))

    def test_minutes_only_even_across_multiple_bits(self):
        original = bytes([0, 16]) + bytes(18)
        modified = bytes([0, 15]) + bytes(18)
        result = compare_program(original, modified, original)
        self.assertEqual(result, ("changed", True, (1,), (), True))

    def test_each_bit_in_both_directions(self):
        for bit in range(8):
            plain = bytes(20)
            flipped = bytes(2) + bytes([1 << bit]) + bytes(17)
            for before, after in ((plain, flipped), (flipped, plain)):
                with self.subTest(bit=bit):
                    result = compare_program(before, after, before)
                    self.assertEqual(result, ("changed", True, (2,), ((2, bit),), False))

    def test_all_offsets_once_and_only_unambiguous_bits(self):
        original = bytes(20)
        modified = bytes([128]) + bytes([3]) * 18 + bytes([1])
        result = compare_program(original, modified, original)
        self.assertEqual(result.changed_offsets, tuple(range(20)))
        self.assertEqual(result.single_bit_changes, ((0, 7), (19, 0)))
        self.assertFalse(result.duration_minutes_only)

    def test_restore_failure_preserves_only_edit_offsets(self):
        original = bytes(20)
        modified = bytes([0, 4]) + bytes(18)
        partial = bytes(19) + bytes([1])
        for restored in (modified, partial):
            result = compare_program(original, modified, restored)
            self.assertEqual(result, ("restore_failed", False, (1,), ((1, 2),), True))

    def test_failed_restoration_takes_priority_over_unchanged(self):
        original = bytes(20)
        result = compare_program(original, original, bytes([1]) + bytes(19))
        self.assertEqual(result, ("restore_failed", False, (), (), False))

    def test_reports_do_not_reveal_values_or_change_direction(self):
        a = b"synthetic example A!"
        b = b"synthetic example B!"
        result = compare_program(a, b, a)
        self.assertEqual(result, compare_program(b, a, b))
        self.assertNotIn("synthetic", repr(result))

    def test_invalid_records_fail_without_private_data(self):
        for invalid in (b"private", b"x" * 19, b"x" * 21, "private", None,
                        bytearray(20), memoryview(bytes(20))):
            for index in range(3):
                inputs = [bytes(20)] * 3
                inputs[index] = invalid
                with self.subTest(index=index), self.assertRaises(ValueError) as error:
                    compare_program(*inputs)
                self.assertEqual(
                    str(error.exception), "Each record must be a bytes object of length 20."
                )


if __name__ == "__main__":
    unittest.main()
