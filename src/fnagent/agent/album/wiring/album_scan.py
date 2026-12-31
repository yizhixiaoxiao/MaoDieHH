"""Registers ``fnagent.next.album_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.album.l2.album import AlbumVision
from fnagent.agent.album.l3.album import AlbumMacros
from fnagent.agent.album.l4.album_scan import album_scan_task
from fnagent.agent.client_config import parse_custom_param
from fnagent.agent.layers.l1 import runtime_adapter
from fnagent.agent.registration import agent_action


def assemble(context) -> AlbumMacros:
    return AlbumMacros(AlbumVision(runtime_adapter.runtime_ops(context)))


@agent_action("fnagent.next.album_scan")
class AlbumScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "图鉴同步参数")
        return album_scan_task(assemble(context), params)
