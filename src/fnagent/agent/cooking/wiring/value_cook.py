"""Registers ``fnagent.next.value_cook``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.client_config import parse_custom_param
from fnagent.agent.cooking.value.l4.value_cook import value_cook_task
from fnagent.agent.cooking.wiring import kitchen as cooking
from fnagent.agent.layers.l1 import runtime_adapter
from fnagent.agent.registration import agent_action


def assemble(context) -> cooking.Kitchen:
    return cooking.kitchen(runtime_adapter.runtime_ops(context))


@agent_action("fnagent.next.value_cook")
class ValueCookNextAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "性价比做饭参数")
        return value_cook_task(assemble(context), params)
