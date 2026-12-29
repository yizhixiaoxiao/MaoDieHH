from __future__ import annotations

from maa.custom_action import CustomAction

from fnagent.agent.daily.exploration import Exploration
from fnagent.agent.registration import agent_action


@agent_action("fnagent.exploration")
class ExplorationAction(CustomAction):
    def run(self, context, argv):
        del argv
        return Exploration(context).run_assist()
