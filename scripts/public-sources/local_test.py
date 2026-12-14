"""Offline lifecycle checks. No database, source request or real model inference."""
import importlib.util
from contextlib import contextmanager, nullcontext, redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


local = load("formal_local", "local.py")
adapter = load("formal_model", "local-model.py")


NO_PERIOD_CHANGES = {"weekly": {"issued": []}, "monthly": {"issued": []}}


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.state = Path(self.directory.name)
        self.state_patch = patch.object(local, "STATE", self.state)
        self.state_patch.start()
        self.snapshot = self.state / "latest-state.json"
        self.snapshot.write_text('{"sources": []}')

    def tearDown(self):
        self.state_patch.stop()
        self.directory.cleanup()

    def test_persistent_settings_reuse_credentials_and_reject_other_database(self):
        first = local.settings()
        second = local.settings()
        self.assertEqual(first, second)
        first["database"] = "unrelated_database"
        (self.state / "runtime.json").write_text(json.dumps(first))
        with self.assertRaisesRegex(RuntimeError, "拒绝操作"):
            local.settings()

    def test_only_authorized_stage_opens_collection_or_local_model(self):
        value = local.settings()
        with patch.dict("os.environ", {"OPENAI_API_KEY": "must-not-inherit", "AIHOT_ENVIRONMENT": "local-demo"}):
            for action in ("init", "collect", "analyze", "check-model", "status"):
                env = local.environment(value, Path("/tools/node"), Path("/tools/pg"), action)
                self.assertNotIn("OPENAI_API_KEY", env)
                self.assertNotIn("ECHO_LOCAL_READER_DIR", env)
                self.assertEqual(env["AIHOT_ENVIRONMENT"], "local-formal")
                self.assertEqual(env["COLLECT_ENABLED"], str(action == "collect").lower())
                self.assertEqual(env["MODEL_CALLS_ENABLED"], str(action in ("analyze", "check-model")).lower())
                self.assertTrue(env["LLM_BASE_URL"].startswith("http://127.0.0.1:"))

    def test_foreign_healthy_port_is_not_claimed(self):
        with patch.object(local, "healthy", return_value=True), patch.object(local, "owned_pid", return_value=None), \
                patch.object(local.subprocess, "Popen") as spawn:
            with self.assertRaisesRegex(RuntimeError, "其他进程"):
                local.service("web", ["node"], {}, "http://127.0.0.1:12345/")
            spawn.assert_not_called()

    def test_stop_does_not_signal_reused_pid(self):
        (self.state / "web.pid").write_text("1234")
        foreign = Mock(stdout="unrelated-user-browser")
        with patch.object(local.subprocess, "run", return_value=foreign), patch.object(local.os, "kill") as kill:
            local.stop_service("web")
            kill.assert_not_called()

    def test_live_marker_on_other_port_is_not_accepted(self):
        with patch.object(local, "healthy", return_value=True), patch.object(local, "owned_pid", return_value=1234), \
                patch.object(local.subprocess, "run", return_value=Mock(stdout="")):
            with self.assertRaisesRegex(RuntimeError, "其他进程"):
                local.service("web", ["node"], {}, "http://127.0.0.1:12345/")

    def test_explicit_tools_do_not_need_bundled_layout(self):
        with patch.object(local.subprocess, "check_output", side_effect=["v24.22.1", "postgres (PostgreSQL) 17.6"]), \
                patch.object(local.importlib.util, "spec_from_file_location") as shared:
            node, pg = local.find_tools("/custom/node", "/custom/pg")
            self.assertEqual(node, Path("/custom/node"))
            self.assertEqual(pg, Path("/custom/pg"))
            shared.assert_not_called()

    def test_stopped_status_and_repeated_stop_preserve_data(self):
        saved = self.state / "latest-state.json"
        saved.write_text('{"articles":[{"id":"kept"}]}')
        with patch.object(local, "find_tools", return_value=(Path("/tools/node"), Path("/tools/pg"))), \
                patch.object(local, "database_running", return_value=False), patch.object(local, "run") as run:
            for action in ("stop", "stop", "status"):
                output = io.StringIO()
                with redirect_stdout(output):
                    local.main([action])
                self.assertFalse(json.loads(output.getvalue())["running"]["database"])
            run.assert_not_called()
        self.assertEqual(json.loads(saved.read_text())["articles"][0]["id"], "kept")

    def test_timer_uses_loopback_cycle_and_catches_up_without_an_empty_model_session(self):
        parsed = local.plistlib.loads(local.launch_plist(Mock(node=None, pg_bin=None, model=None,
            model_python=None, max_minutes=8)).encode())
        self.assertEqual(parsed["ProgramArguments"][-3:], ["cycle", "--max-minutes", "8"])
        self.assertEqual(parsed["StartCalendarInterval"], [{"Minute": 5}, {"Minute": 35}])
        self.assertTrue(parsed["RunAtLoad"])
        with patch.object(local, "initialize") as initialize, patch.object(local, "model_session") as model, \
                patch.object(local, "run") as run, patch.object(local, "cycle_stage", side_effect=[[], {"issued": []},
                    {"ids": [], "currentPrice": False}, NO_PERIOD_CHANGES, {"ranked": 0}]), redirect_stdout(io.StringIO()):
            local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)
        model.assert_not_called()
        initialize.assert_called_once()
        self.assertEqual(run.call_args.args[0][-1], "status")
        self.assertEqual(json.loads((self.state / "last-cycle.json").read_text())["model"], "idle")

    def test_timer_surfaces_failed_sources_without_delaying_ready_editions(self):
        collected = [
            {"sourceId": "no-new-items", "status": "ok", "found": 1, "created": 0, "revised": 0},
            {"sourceId": "cpsc", "status": "failed", "found": 0, "created": 0, "revised": 0,
             "error": "getaddrinfo ENOTFOUND www.cpsc.gov"},
            {"sourceId": "vercel", "status": "failed", "found": 0, "created": 0, "revised": 0,
             "error": "getaddrinfo ENOTFOUND github.com"},
            {"sourceId": "paused", "status": "skipped", "found": 0, "created": 0, "revised": 0},
        ]
        with patch.object(local, "initialize"), patch.object(local, "model_session") as model, \
                patch.object(local, "run") as run, patch.object(local, "cycle_stage", side_effect=[
                    collected, {"issued": ["2026-11-24"]}, {"ids": [], "currentPrice": True}, NO_PERIOD_CHANGES, {"ranked": 0},
                ]) as stage, redirect_stdout(io.StringIO()) as output:
            with self.assertRaisesRegex(RuntimeError, "未完成"):
                local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)

        model.assert_not_called()
        self.assertEqual([call.args[1] for call in stage.call_args_list], ["collect", "editions", "plan", "periods", "hot"])
        self.assertEqual(run.call_args.args[0][-1], "status")
        state = json.loads((self.state / "last-cycle.json").read_text())
        self.assertEqual(state, json.loads(output.getvalue()))
        self.assertEqual(state["collections"], collected)
        self.assertEqual(state["daily"]["issued"], ["2026-11-24"])
        self.assertEqual(state["remaining"], 0)
        self.assertEqual([(entry["phase"], entry["sourceId"]) for entry in state["errors"]],
                         [("collect", "cpsc"), ("collect", "vercel")])

    def test_collect_stage_keeps_result_separate_from_queue_shutdown_logs(self):
        outcome = [{"sourceId": "example", "status": "ok", "found": 2, "created": 0, "revised": 0}]
        queue_log = '{"msg":"queue drain","phase":"complete","count":0}'
        stdout = f"cycle-result {json.dumps(outcome)}\n{queue_log}\n"
        with patch.object(local.subprocess, "run", return_value=Mock(stdout=stdout)):
            self.assertEqual(local.cycle_stage(Path("/tools/node"), "collect", {}), outcome)
        self.assertIn(queue_log, (self.state / "operations.log").read_text())
        with patch.object(local.subprocess, "run", return_value=Mock(stdout=f"cycle-result {queue_log}\n")):
            with self.assertRaisesRegex(RuntimeError, "格式有误"):
                local.cycle_stage(Path("/tools/node"), "collect", {})

    def test_timer_reports_and_keeps_current_failure_evidence_if_model_fails(self):
        with patch.object(local, "initialize"), patch.object(local, "model_session", side_effect=RuntimeError("model unavailable")), \
                patch.object(local, "run") as run, patch.object(local, "cycle_stage", side_effect=[[], {"issued": []},
                    {"ids": ["article"], "currentPrice": True}, NO_PERIOD_CHANGES, {"ranked": 0}]), redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "未完成"):
                local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)
        self.assertEqual(run.call_args.args[0][-1], "status")
        state = json.loads((self.state / "last-cycle.json").read_text())
        self.assertEqual(state["errors"], [{"phase": "analysis", "reason": "model unavailable"}])
        self.assertEqual(state["daily"], {"issued": [], "hot": {"ranked": 0}})

    def test_timer_preserves_unresolved_source_failures_across_unrelated_successes(self):
        last_ok = "2026-11-23T18:35:00Z"
        attempted = "2026-11-24T01:05:00Z"
        next_fetch = "2026-11-24T07:05:00Z"
        cpsc = {"id": "cpsc", "enabled": True, "fail_count": 1, "last_fetch_at": attempted,
                "last_ok_at": last_ok, "next_fetch_at": next_fetch}
        vercel = {**cpsc, "id": "vercel", "last_ok_at": None}
        disabled = {**cpsc, "id": "disabled", "enabled": False}
        unrelated = {"id": "opss", "enabled": True, "fail_count": 0}

        def cycle(collections, sources, status_error=None):
            def refresh_snapshot(_command, _env):
                if status_error is not None:
                    raise status_error
                self.snapshot.write_text(json.dumps({"sources": sources}))

            with patch.object(local, "initialize"), patch.object(local, "run", refresh_snapshot), \
                    patch.object(local, "cycle_stage", side_effect=[collections, {"issued": ["2026-11-24"]},
                        {"ids": [], "currentPrice": True}, NO_PERIOD_CHANGES, {"ranked": 0}]), redirect_stdout(io.StringIO()):
                if status_error is not None or any(row["status"] == "failed" for row in collections):
                    with self.assertRaisesRegex(RuntimeError, "未完成"):
                        local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)
                else:
                    local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)
            return json.loads((self.state / "last-cycle.json").read_text())

        expected = [
            {"sourceId": "cpsc", "failCount": 1, "lastAttemptAt": attempted, "lastOkAt": last_ok, "nextFetchAt": next_fetch},
            {"sourceId": "vercel", "failCount": 1, "lastAttemptAt": attempted, "lastOkAt": None, "nextFetchAt": next_fetch},
        ]
        failed = cycle([{"sourceId": source["id"], "status": "failed"} for source in (cpsc, vercel)],
                       [cpsc, vercel, unrelated, disabled])
        next_round = cycle([{"sourceId": "opss", "status": "ok", "created": 0},
                            {"sourceId": "cpsc", "status": "skipped"}], [cpsc, vercel, unrelated, disabled])
        recovered = cycle([{"sourceId": "cpsc", "status": "ok", "created": 0}],
                          [{**cpsc, "fail_count": 0}, vercel, unrelated, disabled])
        budget = cycle([{"sourceId": "opss", "status": "failed", "error": "budget unavailable"}], [vercel, unrelated])
        healthy = cycle([{"sourceId": "vercel", "status": "ok", "created": 0}], [{**vercel, "fail_count": 0}])
        stale = cycle([], [], OSError("cannot read current source state"))
        self.assertEqual(failed.get("unresolvedSources"), expected)
        self.assertEqual(next_round.get("unresolvedSources"), expected)
        self.assertEqual(next_round["errors"], [])
        self.assertEqual(next_round["daily"]["issued"], ["2026-11-24"])
        self.assertEqual(recovered.get("unresolvedSources"), expected[1:])
        self.assertEqual(budget.get("unresolvedSources"), expected[1:])
        self.assertEqual(budget["errors"][0]["sourceId"], "opss")
        self.assertEqual(healthy.get("unresolvedSources"), [])
        self.assertIn("unresolvedSources", stale)
        self.assertIsNone(stale["unresolvedSources"])
        self.assertEqual(stale["errors"], [{"phase": "status", "reason": "cannot read current source state"}])

    def test_timer_issues_ready_daily_before_background_analysis_and_rechecks_waiting_dates(self):
        steps = []
        initial = {"due": "2026-11-24", "issued": ["2026-11-24"], "waiting": ["2026-11-23"], "refused": []}
        final = {"due": "2026-11-24", "issued": ["2026-11-23"], "waiting": [], "refused": []}
        attempts = iter([initial, final])
        plans = iter([{"ids": ["archive"], "currentPrice": True}, {"ids": [], "currentPrice": True}])

        weekly = {"due": "2026-W47", "issued": ["2026-W47"], "waiting": [], "quiet": [], "refused": []}
        monthly = {"due": "2026-10", "issued": [], "waiting": [], "quiet": [], "refused": []}

        def stage(_node, name, env):
            steps.append(name)
            if name == "collect":
                return []
            if name == "plan":
                return next(plans)
            if name == "editions":
                return next(attempts)
            if name == "periods":
                self.assertEqual(env["MODEL_CALLS_ENABLED"], "false")
                self.assertEqual(env["FEISHU_CONTENT_PUSH_ENABLED"], "false")
                return {"weekly": weekly, "monthly": monthly}
            return {"ranked": 1}

        @contextmanager
        def model(*_args):
            steps.append("model")
            yield

        def analyze(_node, article_id, _env):
            steps.append("analyze")
            return {"articleId": article_id, "state": "complete", "steps": []}

        def run(command, _env):
            steps.append(command[2])

        with patch.object(local, "initialize"), patch.object(local, "model_session", model), \
                patch.object(local, "run", run), patch.object(local, "analyze_stage", analyze), \
                patch.object(local, "cycle_stage", stage), redirect_stdout(io.StringIO()):
            local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)
        self.assertEqual(steps, ["collect", "editions", "plan", "model", "analyze", "plan", "editions", "periods", "hot", "status"])
        state = json.loads((self.state / "last-cycle.json").read_text())
        self.assertEqual(state["daily"], {**final, "issued": ["2026-11-23", "2026-11-24"], "hot": {"ranked": 1}})
        self.assertEqual(state["weekly"], weekly)
        self.assertEqual(state["monthly"], monthly)

    def test_timer_distinguishes_real_article_outcomes_even_when_analysis_exits_zero(self):
        ids = ["eu-one", "eu-two", "nbs-one", "nbs-two", "blocked"]
        outcomes = dict(zip(ids, ["fetching-body", "fetching-body", "unknown-receipt", "unknown-receipt", "block"]))
        outputs = []

        @contextmanager
        def execute(command, **_kwargs):
            self.assertEqual(command[:2], ["/usr/bin/caffeinate", "-i"])
            article_id = command[-1]
            outputs.append(article_id)
            details = json.dumps({"id": article_id, "title": "private excerpt", "state": outcomes[article_id]})
            yield Mock(stdout=io.StringIO(f"analysis {details}\nanalysis-finished\n"), wait=Mock(return_value=0))

        with patch.object(local, "initialize"), patch.object(local, "model_session"), \
                patch.object(local, "run") as run, patch.object(local.subprocess, "Popen", execute), \
                patch.object(local, "cycle_stage", side_effect=[[], {"issued": []},
                    {"ids": ids, "currentPrice": True}, {"ids": ids[:2], "currentPrice": True},
                    {"issued": []}, NO_PERIOD_CHANGES, {"ranked": 0}]) as stage, redirect_stdout(io.StringIO()) as output:
            with self.assertRaisesRegex(RuntimeError, "未完成"):
                local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)

        self.assertEqual(outputs, ids)
        self.assertEqual([call.args[1] for call in stage.call_args_list], ["collect", "editions", "plan", "plan", "editions", "periods", "hot"])
        self.assertEqual(run.call_args.args[0][-1], "status")
        state = json.loads((self.state / "last-cycle.json").read_text())
        self.assertEqual(state["model"], "failed")
        self.assertEqual(state["remaining"], 2)
        self.assertEqual([article["state"] for article in state["modelResults"]],
                         ["incomplete", "incomplete", "failed", "failed", "complete"])
        self.assertEqual([article["steps"][0]["state"] for article in state["modelResults"]], list(outcomes.values()))
        self.assertEqual(state["daily"], {"issued": [], "hot": {"ranked": 0}})
        self.assertNotIn("private excerpt", output.getvalue())
        self.assertIn("private excerpt", (self.state / "operations.log").read_text())

    def test_timer_keeps_deferred_work_visible_if_personal_reader_then_takes_the_model(self):
        article = {"articleId": "first", "state": "incomplete", "steps": []}
        plan = {"ids": ["first", "second"], "currentPrice": True}
        with patch.object(local, "initialize"), patch.object(local, "model_session", side_effect=[
                nullcontext(), BlockingIOError()]), patch.object(local, "run"), \
                patch.object(local, "analyze_stage", return_value=article) as analyze, patch.object(local, "cycle_stage",
                    side_effect=[[], {"issued": []}, plan, plan, {"issued": []}, NO_PERIOD_CHANGES, {"ranked": 0}]), redirect_stdout(io.StringIO()):
            local.run_cycle(local.settings(), Path("/tools/node"), Path("/tools/pg"), None, 8)

        analyze.assert_called_once()
        state = json.loads((self.state / "last-cycle.json").read_text())
        self.assertEqual(state["model"], "incomplete")
        self.assertEqual(state["modelStop"], "reader_busy")
        self.assertEqual(state["attempted"], ["first"])
        self.assertEqual(state["remaining"], 2)
        self.assertEqual(state["errors"], [])

    def test_model_mismatch_is_refused_before_inference(self):
        model = Mock()
        with self.assertRaisesRegex(ValueError, "does not match"):
            adapter.completion(model, {"model": "another-model"})
        model.create_chat_completion.assert_not_called()

    def test_matching_model_uses_real_completion_without_replacing_content(self):
        model = Mock()
        model.tokenize.return_value = [1, 2]
        model.n_ctx.return_value = 32768
        formatter = Mock(return_value=Mock(prompt="formatted input", added_special=False))
        answer = {"choices": [{"message": {"content": "model result"}}]}
        model.create_chat_completion.return_value = answer
        request = {"model": adapter.MODEL_ID, "messages": [{"role": "user", "content": "input"}], "max_tokens": 16384}
        self.assertIs(adapter.completion(model, request, formatter), answer)
        self.assertEqual(model.create_chat_completion.call_args.kwargs["max_tokens"], 16384)

    def test_output_and_combined_context_overflow_are_explicit_failures(self):
        model = Mock()
        with self.assertRaisesRegex(ValueError, "output limit"):
            adapter.completion(model, {"model": adapter.MODEL_ID, "max_tokens": 16385})
        model.tokenize.return_value = [1] * 18000
        model.n_ctx.return_value = 32768
        formatter = Mock(return_value=Mock(prompt="long input", added_special=False))
        with self.assertRaisesRegex(ValueError, "context limit"):
            adapter.completion(model, {"model": adapter.MODEL_ID, "messages": [], "max_tokens": 16384}, formatter)
        model.create_chat_completion.assert_not_called()


if __name__ == "__main__":
    unittest.main()
