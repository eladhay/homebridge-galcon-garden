"""Offline GL7001A program comparisons. No record values leave the function."""

from typing import NamedTuple


class ProgramComparison(NamedTuple):
    status: str
    restored: bool
    changed_offsets: tuple[int, ...]
    single_bit_changes: tuple[tuple[int, int], ...]
    duration_minutes_only: bool


def compare_program(original: bytes, modified: bytes, restored: bytes) -> ProgramComparison:
    """Compare an edit and a subsequent independent read after restoration.

    Offsets start at zero. For each byte with exactly one changed bit, report
    (offset, bit index), counting from the least significant bit at zero.
    Only offset 1 has evidence for duration minutes in the tested weekly form.
    This comparison neither validates that form nor interprets other fields.
    """
    for record in (original, modified, restored):
        if type(record) is not bytes or len(record) != 20:
            raise ValueError("Each record must be a bytes object of length 20.")

    offsets = []
    single_bits = []
    for offset, (before, after) in enumerate(zip(original, modified)):
        difference = before ^ after
        if difference:
            offsets.append(offset)
            if (difference & (difference - 1)) == 0:
                single_bits.append((offset, difference.bit_length() - 1))

    matches = restored == original
    status = "changed" if offsets else "unchanged"
    if not matches:
        status = "restore_failed"
    return ProgramComparison(
        status, matches, tuple(offsets), tuple(single_bits), offsets == [1]
    )
