"""Registers ``fnagent.next.cooking_inventory_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.next.l1 import runtime_adapter
from fnagent.agent.next.l4.cooking_inventory_scan import inventory_scan_task
from fnagent.agent.registration import agent_action

from . import cooking


def assemble(context):
    return cooking.inventory_macros(runtime_adapter.runtime_ops(context))


@agent_action("fnagent.next.cooking_inventory_scan")
class CookingInventoryScanAction(CustomAction):
    def run(self, context, argv):
        return inventory_scan_task(assemble(context))
