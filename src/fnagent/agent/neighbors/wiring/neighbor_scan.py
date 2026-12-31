"""Registers ``fnagent.neighbor_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.client_config import parse_custom_param
from fnagent.agent.layers.l1 import runtime_adapter
from fnagent.agent.neighbors.gifts import gift_icons, neighbor_gifts
from fnagent.agent.neighbors.l2.neighbors import NeighborVision
from fnagent.agent.neighbors.l3.neighbors import NeighborMacros
from fnagent.agent.neighbors.l4.neighbor_scan import neighbor_scan_task
from fnagent.agent.registration import agent_action


def assemble(context) -> NeighborMacros:
    return NeighborMacros(NeighborVision(runtime_adapter.runtime_ops(context), gift_icons()), neighbor_gifts())


@agent_action("fnagent.neighbor_scan")
class NeighborScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "友邻喜好扫描参数")
        return neighbor_scan_task(assemble(context), params)
