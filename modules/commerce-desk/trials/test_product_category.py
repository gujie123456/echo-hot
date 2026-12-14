"""Run with the same Python environment as product-category.py."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location("category_trial", Path(__file__).with_name("product-category.py"))
trial = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trial)


class CategoryTrialTest(unittest.TestCase):
    def test_known_variants_share_one_partition_without_guessing_brand(self):
        titles = ["Vogan 33 inch white vanity", "Black Vogan 48 inch vanity", "Vogan oak bathroom cabinet",
                  "All-clad 7 qt. slow cooker", "All-clad electrics 6.5 qt. slow cooker", "Erith vase"]
        groups = trial.groups_for(titles)
        self.assertEqual(len(set(groups[:3])), 1)
        self.assertEqual(groups[3], groups[4])
        self.assertNotEqual(groups[0], groups[3])
        self.assertEqual(len({trial.split_for(group) for group in groups[:3]}), 1)

    def test_literal_baseline_abstains_when_category_names_conflict(self):
        categories = ["Dining Chairs", "Accent Chairs", "Beds"]
        self.assertEqual(trial.literal_suggestion("wood dining chair", categories), "Dining Chairs")
        self.assertIsNone(trial.literal_suggestion("accent dining chair", categories))
        self.assertIsNone(trial.literal_suggestion("metal bookcase", categories))

    def test_threshold_is_chosen_only_if_validation_has_enough_correct_independent_blocks(self):
        truth = np.array(["Beds"] * 120 + [trial.OUTSIDE] * 20)
        guesses = np.array(["Beds"] * 140)
        margins = np.array([1.0] * 120 + [0.1] * 20)
        groups = np.array([f"group-{i}" for i in range(140)])
        threshold, _ = trial.choose_margin(truth, guesses, margins, groups)
        self.assertEqual(threshold, 0.25)
        self.assertIsNone(trial.choose_margin(truth, guesses, margins, np.array(["same"] * 140))[0])
        self.assertIsNone(trial.choose_margin(np.array([trial.OUTSIDE] * 140), guesses, margins, groups)[0])

    def test_outside_scope_suggestions_count_as_misfills_and_all_manual_has_no_error_rate(self):
        truth = np.array(["Beds", trial.OUTSIDE, "Dining Chairs"])
        measured = trial.totals(truth, np.array(["Beds", "Beds", None], dtype=object))
        self.assertEqual(measured["wrong"], 1)
        self.assertEqual(measured["outside_single_category_scope_suggested"], 1)
        self.assertEqual(measured["complete_match_failure_rate"], 0.5)
        self.assertIsNone(trial.totals(truth, np.array([None] * 3, dtype=object))["complete_match_failure_rate"])

    def test_parallel_membership_is_incomplete_rather_than_an_unrelated_category(self):
        result = trial.category_errors(["Accent Chairs|Dining Chairs", "Beds", "Beds", "End Tables"],
                                       ["Dining Chairs", "Desks", "Beds", None])
        self.assertEqual(result["wrong_category"], 1)
        self.assertEqual(result["missing_parallel_category"], 1)
        self.assertEqual(result["wrong_category_rate"], 0.333333)

    def test_changed_source_is_rejected_before_fitting(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "product.csv"
            path.write_text("product_id\tproduct_name\tproduct_class\n1\tbed\tBeds\n")
            with self.assertRaisesRegex(ValueError, "does not match"):
                trial.read_products(path)


if __name__ == "__main__":
    unittest.main()
