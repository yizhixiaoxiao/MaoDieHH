from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.action.assist.hands import Hands
from fnagent.agent.action.assist.kinds import KINDS
from fnagent.agent.action.assist.loop import Loop
from fnagent.agent.registration import agent_action


@agent_action("fnagent.exploration")
class ExplorationAction(CustomAction):
    def run(self, context, argv):
        del argv
        return Loop(Hands(context), KINDS).run()
