import io
import os
from pathlib import Path
import sys

if isinstance(sys.stdout, io.TextIOWrapper):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if isinstance(sys.stderr, io.TextIOWrapper):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from fnagent.agent.runtime_paths import data_directory
from fnagent.paths import app_root

project_dir = app_root()
data_dir = data_directory(project_dir)

if not os.environ.get("MAAFW_BINARY_PATH"):
    for maafw_dir in (project_dir / "maafw", Path.cwd() / "maafw"):
        if maafw_dir.is_dir():
            os.environ["MAAFW_BINARY_PATH"] = str(maafw_dir)
            break

from maa.agent.agent_server import AgentServer
from maa.tasker import Tasker

from fnagent.agent.log_rotation import configure_agent_log_rotation

import fnagent.agent.action.auto_recovery
import fnagent.agent.action.bazaar_bridge_fishing
import fnagent.agent.action.beachcombing
import fnagent.agent.action.claim_tasks
import fnagent.agent.action.close_game
import fnagent.agent.action.coastal_fishing
import fnagent.agent.action.coastal_route_test
import fnagent.agent.action.custom_movement
import fnagent.agent.action.daily_config
import fnagent.agent.action.daily_tasks
import fnagent.agent.action.exploration
import fnagent.agent.action.flower_placement
import fnagent.agent.action.game_key
import fnagent.agent.action.glenn_food
import fnagent.agent.action.glenn_sell
import fnagent.agent.action.inland_lake_fishing
import fnagent.agent.action.pond_route
import fnagent.agent.action.island_map
import fnagent.agent.action.map_player_locate
import fnagent.agent.action.minimap_goto
import fnagent.agent.action.motion_calibrate_action
import fnagent.agent.action.music_play
import fnagent.agent.action.npc_chat
import fnagent.agent.action.npc_visit
import fnagent.agent.action.open_meteors
import fnagent.agent.action.recipe_explore
import fnagent.agent.action.recipe_hint
import fnagent.agent.action.shop_bulk_buy
import fnagent.agent.action.shop_item_scan
import fnagent.agent.action.star_visit
import fnagent.agent.action.start_game
import fnagent.agent.action.tree_chopping
import fnagent.agent.action.tree_chopping_pickup
import fnagent.agent.album.wiring.album_scan  # refactored edition (fnagent.agent.layers)
import fnagent.agent.backpack.wiring.backpack_scan  # refactored edition (fnagent.agent.layers)
import fnagent.agent.neighbors.wiring.neighbor_scan  # refactored edition (fnagent.agent.layers)
import fnagent.agent.cooking.wiring.inventory_scan  # refactored edition (fnagent.agent.layers)
import fnagent.agent.cooking.wiring.recipe_scan  # refactored edition (fnagent.agent.layers)
import fnagent.agent.cooking.wiring.auto_cook  # refactored edition (fnagent.agent.layers)
import fnagent.agent.cooking.wiring.value_cook  # refactored edition (fnagent.agent.layers)
import fnagent.agent.crafting.wiring.craft_queue  # refactored edition (fnagent.agent.layers)
import fnagent.agent.recognition.ui_template


def main():
    agent_log_dir = data_dir / "debug" / "agent"
    agent_log_dir.mkdir(parents=True, exist_ok=True)
    Tasker.set_log_dir(str(agent_log_dir))
    configure_agent_log_rotation(agent_log_dir, Tasker.set_log_dir)
    if len(sys.argv) < 2:
        print("Usage: python main.py <socket_id>")
        print("socket_id is provided by AgentIdentifier.")
        sys.exit(1)
    socket_id = sys.argv[-1]
    if not AgentServer.start_up(socket_id):
        raise RuntimeError("AgentServer failed to start")
    if os.environ.get("FN_NOTIFY_READY") == "1":
        print("FN_AGENT_READY", flush=True)
    AgentServer.join()
    AgentServer.shut_down()


if __name__ == "__main__":
    main()
