"""Task adapter for the shared Star Code visit workflow."""
from maa.custom_action import CustomAction

from fnagent.agent.client_config import parse_custom_param
from fnagent.agent.daily.runtime import Runtime
from fnagent.agent.registration import agent_action
from fnagent.agent.star_visit import visit_by_star_code


@agent_action("fnagent.star_visit")
class StarVisit(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param)
        return visit_by_star_code(Runtime(context, allow_background=False), params.get("star_code", ""))
