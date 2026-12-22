import json
from pathlib import Path
import subprocess
import sys
import unittest

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
from review_timing import example, report


class Summary(unittest.TestCase):
    def test_phases_and_privacy(self):
        start, raw, receipt = example()
        text = report(start, raw, receipt)
        self.assertEqual(text.count('Waiting for more readings'), 2)
        self.assertIn('Estimated 3:11 remaining', text)
        self.assertIn('Idle reported after estimated finish', text)
        self.assertNotIn('13:05', text)
        self.assertEqual(text.splitlines()[1].split()[:5], ['1', '5500', '2400', '1500', '9400'])
        for row in map(json.loads, raw.splitlines()):
            self.assertNotIn(str(row['marks']['received'][0]), text)
        self.assertNotIn(receipt.decode().strip(), text)

    def test_no_partial_report(self):
        start, raw, receipt = example()
        for broken in (raw[:-1], raw + raw, raw.replace(b'"tag":[89,0]', b'"tag":[89,1]')):
            with self.assertRaises(ValueError):
                report(start, broken, receipt)

    def test_only_an_offline_example_at_command_line(self):
        for option in ['--example', '--observe', '--help']:
            result = subprocess.run([sys.executable, '-ISB', str(here/'review_timing.py'), option],
                                    cwd=here.parent, stdin=subprocess.DEVNULL, capture_output=True,
                                    encoding='utf-8', timeout=10)
            self.assertEqual(result.stderr, '')
            self.assertEqual(result.returncode, 0 if option == '--example' else 1)
            self.assertEqual('Fictional Weekly run' in result.stdout, option == '--example')
            self.assertEqual('Estimated 3:11' in result.stdout, option == '--example')


if __name__ == '__main__':
    unittest.main()
