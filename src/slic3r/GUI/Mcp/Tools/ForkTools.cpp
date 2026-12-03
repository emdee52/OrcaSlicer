// [ORCAPORT FILE] MCP-4 - this fork's own state over upstream's MCP server.
//
// Upstream's tools cannot see the fork's additions: the OraExt project and app keys are kept out of the published
// project options, its plate recipes live on the plate, and a volume's paint (the fork's typed support styles,
// counterbore bridging, Support Zones) is in the triangle selector, not in object_list. Two commands cover that:
// orcaext_list reads the keys, orcaext_set writes one,
// and object_features dumps the per-volume paint.

#include "slic3r/GUI/Mcp/McpTools.hpp"

#include "slic3r/GUI/GUI_App.hpp"
#include "slic3r/GUI/PartPlate.hpp"
#include "slic3r/GUI/Plater.hpp"

#include "libslic3r/AppConfig.hpp"
#include "libslic3r/Config.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/PresetBundle.hpp"
#include "libslic3r/PrintConfig.hpp"

#include "libslic3r/OrcaExt/FreeZ.hpp"
#include "libslic3r/OrcaExt/IdleToolPowerDown.hpp"

#include <algorithm>
#include <string>
#include <vector>

namespace Slic3r { namespace GUI { namespace Mcp {

using nlohmann::json;

namespace {

// The fork's project-level keys: project_config holds them so no preset is dirtied, and upstream's project tools keep to
// their own five keys, so they are listed and written here.
const std::vector<std::string>& fork_project_keys()
{
    static const std::vector<std::string> keys{
        // BT-1
        "bed_temperature_offset",
        // BF-1
        "initial_layer_bottom_surface_flow_delta", "initial_layer_bottom_surface_flow_auto"};
    return keys;
}

// App-level keys, in AppConfig: the machine preferences and the local tables nothing else can reach.
struct ForkAppKey
{
    const char* key;
    bool        is_bool;
    const char* description;
};

const std::vector<ForkAppKey>& fork_app_keys()
{
    static const std::vector<ForkAppKey> keys{
        {"orca_ext_idle_tool_power_down", true, "MT-1: switch a finished tool off instead of holding its temperature"},
        {"orca_ext_idle_tool_deep_sleep", true, "MT-2: also switch a tool off while it waits"},
        {"orca_ext_free_z", true, "AS-1: free-Z placement, objects need not sit on the bed"},
        {"orca_ext_snap_drag", true, "AS-3: Snap & Drag"},
        {"orca_ext_snap_drag_bed", true, "AS-3: also snap to the bed"},
        {"orca_ext_snap_drag_group", true, "AS-3: snap to other objects"},
        {"orca_ext_material_automation", false, "MA-1: the local per-material recipe table"},
        {"first_layer_flow_plates", false, "PA-1: the local per-plate-type first-layer flow table"}};
    return keys;
}

const ForkAppKey* find_app_key(const std::string& key)
{
    for (const ForkAppKey& info : fork_app_keys())
        if (key == info.key)
            return &info;
    return nullptr;
}

// The fork's PrintConfig keys do not need this command: settings_get/settings_set reach them, so only the project,
// plate and app scopes are listed here.

json app_preferences_json()
{
    json out = json::array();
    for (const ForkAppKey& info : fork_app_keys())
        out.push_back({{"key", info.key},
                       {"value", info.is_bool ? json(wxGetApp().app_config->get_bool(info.key)) :
                                                json(wxGetApp().app_config->get(info.key))},
                       {"type", info.is_bool ? "bool" : "string"},
                       {"description", info.description}});
    return out;
}

void apply_app_key(const std::string& key, const json& value)
{
    // The setters the Preferences checkboxes call, so a key set here behaves as one set there.
    if (key == "orca_ext_idle_tool_power_down")
        OrcaExt::set_idle_tool_power_down(value.get<bool>());
    else if (key == "orca_ext_idle_tool_deep_sleep")
        OrcaExt::set_idle_tool_power_down_deep(value.get<bool>());
    else if (key == "orca_ext_free_z")
        OrcaExt::set_free_z(value.get<bool>());
    // AS-3 reads its three keys straight from AppConfig; MA-1 and PA-1 read theirs when a plate is applied.
}

json volume_features(const ModelVolume& volume)
{
    const json painted{{"support", volume.is_fdm_support_painted()},
                       {"seam", volume.is_seam_painted()},
                       {"multi_material", volume.is_mm_painted()},
                       {"fuzzy_skin", volume.is_fuzzy_skin_painted()},
                       {"counterbore_bridge", volume.is_counterbore_bridge_painted()},
                       {"painted_modifier", !volume.painted_modifier_facets.empty()}};
    json zones = json::object();
    if (const auto* gesture = dynamic_cast<const ConfigOptionString*>(volume.config.option("support_zone_gesture")))
        zones["gesture"] = gesture->value;
    if (const auto* lean = dynamic_cast<const ConfigOptionFloat*>(volume.config.option("support_zone_lean_deg")))
        zones["lean_deg"] = lean->value;
    if (const auto* roof_only = dynamic_cast<const ConfigOptionBool*>(volume.config.option("support_zone_roof_only")))
        zones["roof_only"] = roof_only->value;
    if (const auto* solid = dynamic_cast<const ConfigOptionBool*>(volume.config.option("support_zone_solid")))
        zones["solid"] = solid->value;
    if (const auto* land_only = dynamic_cast<const ConfigOptionBool*>(volume.config.option("support_zone_land_only")))
        zones["land_only"] = land_only->value;
    return {{"painted", painted}, {"support_zones", zones}, {"any_painted", volume.is_any_painted()}};
}

json project_key_entry(const DynamicPrintConfig& config, const std::string& key)
{
    json entry{{"key", key}, {"present", config.option(key) != nullptr}};
    if (const ConfigOption* opt = config.option(key))
        entry["value"] = opt->serialize();
    if (const ConfigOptionDef* def = print_config_def.get(key); def != nullptr && def->default_value)
        entry["default"] = def->default_value->serialize();
    return entry;
}

} // namespace

void register_fork_tools(CommandCatalog& catalog)
{
    NativeCommand list = inspect_tool(
        "orcaext_list", L("This fork's own settings"),
        "Read what this fork adds beyond upstream and what upstream's settings tools cannot reach: its project-level keys "
        "(BT-1's bed-temperature offset, BF-1's first-layer flow), its local app keys (MT-1/MT-2 idle hotends, AS-1 free-Z, "
        "AS-3 Snap & Drag, MA-1's material table, PA-1's plate flow table) and each plate's MA-1 recipe mask. The fork's "
        "PrintConfig keys (hybrid walls, support weave, seam notch, NeoWave and so on) are not repeated here: settings_list "
        "and settings_get already reach them. Write one with orcaext_set.",
        object_schema({}), [](const json&, ToolContext& ctx) {
            return ToolResult::ok(ctx.run_ui([] {
                json out;
                const PresetBundle& bundle = *wxGetApp().preset_bundle;
                json                 project = json::array();
                for (const std::string& key : fork_project_keys())
                    project.push_back(project_key_entry(bundle.project_config, key));
                out["project"] = std::move(project);
                out["app"]     = app_preferences_json();

                json plates = json::array();
                PartPlateList& list = wxGetApp().plater()->get_partplate_list();
                for (int index = 0; index < list.get_plate_count(); ++index)
                    if (const PartPlate* plate = list.get_plate(index))
                        plates.push_back({{"plate", index}, {"material_recipes", plate->material_recipes()}});
                out["plates"] = std::move(plates);
                return out;
            }));
        });
    catalog.add(std::move(list));

    NativeCommand set = mutate_tool(
        "orcaext_set", L("Set one of this fork's settings"),
        "Write one key orcaext_list lists, by scope: project (a fork project setting, kept in the project config so no "
        "preset is dirtied), app (a local AppConfig key, applied through the same setters the Preferences checkboxes use) "
        "or plate (MA-1's recipe mask of one plate). The fork's PrintConfig keys go through settings_set instead.",
        object_schema({{"scope", enum_prop({"project", "app", "plate"}, "Which keys the call names. Default project.")},
                       {"key", prop("string", "The key. For scope plate: material_recipes.")},
                       {"value", {{"description", "The value: a bool, a number or a string, as the key takes it."}}},
                       {"plate", prop("integer", "With scope plate: the plate's index, 0-based.")}},
                      {"key", "value"}),
        [](const json& args, ToolContext& ctx) {
            const std::string scope = args.value("scope", std::string("project"));
            const std::string key   = arg_string(args, "key");
            const json&       value = args.at("value");
            return ToolResult::ok(ctx.run_ui([&]() -> json {
                if (scope == "project") {
                    if (std::find(fork_project_keys().begin(), fork_project_keys().end(), key) == fork_project_keys().end())
                        throw ToolFailure("Unknown project key: " + key + "; orcaext_list lists them.");
                    const ConfigOptionDef* def = print_config_def.get(key);
                    if (def == nullptr)
                        throw ToolFailure("No such setting: " + key);
                    ConfigOption* opt = nullptr;
                    switch (def->type) {
                    case coBool: opt = new ConfigOptionBool(value.get<bool>()); break;
                    case coInt: opt = new ConfigOptionInt(value.get<int>()); break;
                    case coFloat: opt = new ConfigOptionFloat(value.get<double>()); break;
                    case coPercent: opt = new ConfigOptionPercent(value.get<double>()); break;
                    case coString: opt = new ConfigOptionString(value.get<std::string>()); break;
                    default: throw ToolFailure("This key's type cannot be written here; use settings_set.");
                    }
                    DynamicPrintConfig& project = wxGetApp().preset_bundle->project_config;
                    project.set_key_value(key, opt);
                    wxGetApp().plater()->on_config_change(project);
                    return {{"scope", scope}, {"key", key}, {"value", opt->serialize()}};
                }
                if (scope == "app") {
                    const ForkAppKey* info = find_app_key(key);
                    if (info == nullptr)
                        throw ToolFailure("Unknown app key: " + key + "; orcaext_list lists them.");
                    if (info->is_bool) {
                        const bool on = value.get<bool>();
                        wxGetApp().app_config->set_bool(key, on);
                        wxGetApp().app_config->save();
                        apply_app_key(key, value);
                        return {{"scope", scope}, {"key", key}, {"value", on}};
                    }
                    const std::string text = value.is_string() ? value.get<std::string>() : value.dump();
                    wxGetApp().app_config->set(key, text);
                    wxGetApp().app_config->save();
                    return {{"scope", scope}, {"key", key}, {"value", text}};
                }
                if (scope == "plate") {
                    if (key != "material_recipes")
                        throw ToolFailure("The plate scope writes material_recipes only.");
                    const int index = arg_int(args, "plate", -1);
                    PartPlate* plate = index >= 0 ? wxGetApp().plater()->get_partplate_list().get_plate(index) : nullptr;
                    if (plate == nullptr)
                        throw ToolFailure("plate is not a plate of the project.");
                    const int mask = value.get<int>();
                    plate->set_material_recipes(mask);
                    return {{"scope", scope}, {"plate", index}, {"key", key}, {"value", plate->material_recipes()}};
                }
                throw ToolFailure("scope is project, app or plate.");
            }));
        });
    catalog.add(std::move(set));

    NativeCommand features = inspect_tool(
        "object_features", L("This fork's per-volume paint"),
        "Read this fork's per-volume annotations, which object_list does not carry: the painted facet sets (support, with "
        "the fork's typed styles, seam, multi-material, fuzzy skin, counterbore bridging, painted modifier) and a Support "
        "Zone volume's settings. Names every object and its parts, with their ids and types. Give object to keep to one "
        "object (its index, as object_list numbers them); without it every object is listed.",
        object_schema({{"object", prop("integer", "One object's index, as object_list numbers them. Omit for all.")}}),
        [](const json& args, ToolContext& ctx) {
            return ToolResult::ok(ctx.run_ui([&] {
                const Plater& plater = *wxGetApp().plater();
                const Model&  model  = plater.model();
                const int     only   = arg_int(args, "object", -1);
                if (only >= int(model.objects.size()))
                    throw ToolFailure("object is not an object of the project.");
                json objects = json::array();
                for (int index = 0; index < int(model.objects.size()); ++index) {
                    if (only >= 0 && index != only)
                        continue;
                    const ModelObject* object = model.objects[std::size_t(index)];
                    json               volumes = json::array();
                    for (int v = 0; v < int(object->volumes.size()); ++v) {
                        const ModelVolume* volume = object->volumes[std::size_t(v)];
                        volumes.push_back({{"part", v},
                                           {"id", int(volume->id().id)},
                                           {"name", volume->name},
                                           {"type", int(volume->type())},
                                           {"features", volume_features(*volume)}});
                    }
                    objects.push_back({{"object", index},
                                       {"id", int(object->id().id)},
                                       {"name", object->name},
                                       {"parts", std::move(volumes)}});
                }
                return json{{"objects", std::move(objects)}};
            }));
        });
    catalog.add(std::move(features));
}

}}} // namespace Slic3r::GUI::Mcp
