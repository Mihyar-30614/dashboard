import { loadApps } from "../server/config.js";
import { loadDataSources } from "../server/dataSources.js";
import { hosts } from "../server/security/hosts.js";
import { WIDGETS } from "../server/widgets/registry.js";

const count = obj => Object.keys(obj).length;
console.log(`Valid configuration for ${count(loadApps())} active apps, ${hosts.size} server${hosts.size === 1 ? "" : "s"}, ${count(loadDataSources())} SQL sources and ${WIDGETS.length} widgets.`);
