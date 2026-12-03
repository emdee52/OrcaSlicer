#ifndef slic3r_GLGizmoCut_hpp_
#define slic3r_GLGizmoCut_hpp_

#include "GLGizmoBase.hpp"
#include "GLGizmosCommon.hpp"
#include "slic3r/GUI/GLSelectionRectangle.hpp"
#include "slic3r/GUI/GLModel.hpp"
#include "slic3r/GUI/I18N.hpp"
#include "libslic3r/TriangleMesh.hpp"
#include "libslic3r/Model.hpp"
#include "libslic3r/CutUtils.hpp"
#include "libslic3r/ObjectID.hpp"
#include "imgui/imgui.h"
#include "libslic3r/Point.hpp"
#include "slic3r/GUI/MeshUtils.hpp"
#include <map>
#include <vector>
#include <memory>
#include "slic3r/GUI/SceneRaycaster.hpp"
#include <cstddef>
#include <utility>
#include <wx/string.h>
#include <string>
#include <wx/event.h>
#include <functional>
#include "libslic3r/Color.hpp"
#include <chrono>

namespace Slic3r {

enum class CutConnectorType : int;
class ModelVolume;
class GLShaderProgram;
struct CutConnectorAttributes;

namespace GUI {
class Selection;

enum class SLAGizmoEventType : unsigned char;

namespace CommonGizmosDataObjects { class ObjectClipper; }

class GLGizmoCut3D : public GLGizmoBase
{
    enum GrabberID {
        X = 0,
        Y,
        Z,
        CutPlane,
        CutPlaneZRotation,
        CutPlaneXMove,
        CutPlaneYMove,
        Count,
    };

    Transform3d                 m_rotation_m{ Transform3d::Identity() };
    double                      m_snap_step{ 1.0 };
    int                         m_connectors_group_id;

    // archived values 
    Vec3d m_ar_plane_center { Vec3d::Zero() };
    Transform3d m_start_dragging_m{ Transform3d::Identity() };

    Vec3d m_plane_center{ Vec3d::Zero() };
    // data to check position of the cut palne center on gizmo activation
    Vec3d m_min_pos{ Vec3d::Zero() };
    Vec3d m_max_pos{ Vec3d::Zero() };
    Vec3d m_bb_center{ Vec3d::Zero() };
    Vec3d m_center_offset{ Vec3d::Zero() };

    BoundingBoxf3 m_bounding_box;
    BoundingBoxf3 m_transformed_bounding_box;

    // values from RotationGizmo
    double m_radius{ 0.0 };
    double m_grabber_radius{ 0.0 };
    double m_grabber_connection_len{ 0.0 };
    Vec3d  m_cut_plane_start_move_pos {Vec3d::Zero()};

    double m_snap_coarse_in_radius{ 0.0 };
    double m_snap_coarse_out_radius{ 0.0 };
    double m_snap_fine_in_radius{ 0.0 };
    double m_snap_fine_out_radius{ 0.0 };

    // dragging angel in hovered axes
    double m_angle{ 0.0 };

    TriangleMesh    m_connector_mesh;
    // workaround for using of the clipping plane normal
    Vec3d           m_clp_normal{ Vec3d::Ones() };

    Vec3d           m_line_beg{ Vec3d::Zero() };
    Vec3d           m_line_end{ Vec3d::Zero() };

    Vec2d           m_ldown_mouse_position{ Vec2d::Zero() };

    GLModel m_grabber_connection;
    GLModel m_cut_line;

    PickingModel m_plane;
    PickingModel m_sphere;
    PickingModel m_cone;
    PickingModel m_cube;
    std::map<CutConnectorAttributes, PickingModel> m_shapes;
    std::vector<std::shared_ptr<SceneRaycasterItem>> m_raycasters;

    GLModel m_circle;
    GLModel m_scale;
    GLModel m_snap_radii;
    GLModel m_reference_radius;
    GLModel m_angle_arc;

    Vec3d   m_cut_normal{ Vec3d::UnitZ() };

    struct InvalidConnectorsStatistics
    {
        unsigned int    outside_cut_contour;
        unsigned int    outside_bb;
        bool            is_overlap;

        void invalidate() {
            outside_cut_contour = 0;
            outside_bb = 0;
            is_overlap = false;
        } 
    } m_info_stats;

    bool m_keep_upper{ true };
    bool m_keep_lower{ true };
    bool m_keep_as_parts{ false };
    bool m_place_on_cut_upper{ true };
    bool m_place_on_cut_lower{ false };
    bool m_rotate_upper{ false };
    bool m_rotate_lower{ false };

    // [ORCAPORT:CUT-4] BEGIN - split the parts of a cut result that do not touch each other
    // A kept solid may consist of several shells that do not touch each other. Split each one into its
    // own part: parts of the result object with "Cut to parts", separate objects without it.
    bool m_split_disconnected{ false };
    // [ORCAPORT:CUT-4] END

    // CUT-2: when the user selected a single MODEL_PART volume of a multi-part object, only that
    // part is cut and every other part is carried into the single result object untouched. Empty
    // means the whole object/instance is cut (stock behaviour). Requires KeepAsParts.
    std::vector<int> m_cut_volume_idxs;
    bool is_single_part_cut() const { return !m_cut_volume_idxs.empty(); }

    // HF-2 "Fill from above": reproduce the manual cut/duplicate/lower workflow non-destructively.
    // The slab of the object between the cut plane and `m_fill_offset` along the cut normal is added
    // to the object as a positive MODEL_PART volume, lowered by the same offset. Where the surface
    // above the mark is prismatic (the engraved wall of a watermark) the lowered slab reproduces the
    // un-engraved surface and plugs the recess, with no boolean and no fitted plane.
    bool   m_fill_from_above { false };
    float  m_fill_offset { 6.0f };

    // Input params for cut with tongue and groove
    Cut::Groove m_groove;
    bool m_groove_editing { false };

    bool m_is_slider_editing_done { false };

    // Multiple Dovetail cuts
    int m_groove_count_init { 1 };
    int m_groove_count { 1 };
    // The active edit of an integer groove field already has its undo snapshot.
    bool m_int_input_snapshot_taken { false };
    float m_groove_gap { 10.f }; // distance between multiple dovetail cuts
    float m_groove_gap_init { 10.f }; 

    // CUT-3 shaped ("cookie cutter") cut: profile kind (see CutShapeKind) and its size in mm
    // (diameter for Circle, side for Square, across-flats for Hexagon).
    int   m_shape_kind { int(CutShapeKind::Circle) };
    float m_shape_size { 10.f };
    // Outline preview is a cached line loop, rebuilt when the profile or its size changes.
    GLModel m_shape_outline;
    int     m_shape_outline_kind { -1 };
    float   m_shape_outline_size { -1.f };

    // When off, the shape cuts a blind pocket of this depth (mm) into the object instead of
    // going all the way through. Depth is measured from the cut plane along the cut normal.
    bool  m_shape_through { true };
    float m_shape_depth { 5.f };
    // Translucent overlay of the part(s) the shape will cut, shown in Shape mode.
    GLModel m_shape_highlight;
    size_t  m_shape_highlight_sig { 0 };
    // The intersection overlay needs a mesh boolean, so it is throttled rather than rebuilt per frame.
    std::chrono::steady_clock::time_point m_shape_highlight_time {};

    // Input params for cut with snaps
    float m_snap_bulge_proportion{ 0.15f };
    float m_snap_space_proportion{ 0.3f };

    bool m_hide_cut_plane{ false };
    bool m_connectors_editing{ false };
    bool m_cut_plane_as_circle{ false };
    // When on, the next left click on the object aligns the cut plane to the clicked facet.
    bool m_pick_face_mode{ false };

    // Translucent highlight of the flat face under the cursor while in pick-face mode.
    GLModel          m_face_highlight;
    const GLVolume*  m_hover_volume{ nullptr };
    int              m_hover_facet{ -1 };
    FaceRegionCache  m_face_cache;

    // Alt-held snap of the cut-plane centre: candidates of the hovered face, the hysteresis lock
    // that keeps the target under the cursor, and the marker spheres. Mirrors the Holes tool.
    std::vector<FaceSnapPoint> m_snap_points;
    const ModelVolume*         m_snap_points_mv{ nullptr };
    const GLVolume*            m_snap_points_volume{ nullptr };
    int                        m_snap_points_facet{ -1 };
    std::vector<int> m_snap_points_region; // facets of the same flat face as that triangle
    size_t                     m_snap_points_mode{ size_t(-1) }; // mode the marker set was built for
    // Planar mode snaps to the coordinates that actually move the plane, one per distinct cut, and
    // recomputes that shorter list when the plane pose it was derived from changes.
    std::vector<FaceSnapPoint> m_snap_points_visible;
    bool                       m_snap_visible_valid{ false };
    Vec3d                      m_snap_visible_normal{ Vec3d::Zero() };
    Vec3d                      m_snap_visible_center{ Vec3d::Zero() };
    FaceSnapPoint              m_snap_lock; // mesh space
    double                     m_snap_lock_tol{ 0.0 };
    bool                       m_snap_locked{ false };
    const ModelVolume*         m_snap_lock_mv{ nullptr };
    double                     m_snap_radius{ 0.0 };
    GLModel                    m_snap_markers[5]; // indexed by int(FaceSnapKind) - 1
    GLModel                    m_snap_marker_active;

    Vec3d snap_plane_center(const Vec3d& center);
    void  build_snap_markers();
    void  render_snap_markers();
    void  set_active_snap_marker(const FaceSnapPoint& p);

    float m_connector_depth_ratio{ 3.f };
    float m_connector_size{ 2.5f };
    float m_connector_angle{ 0.f };

    float m_connector_depth_ratio_tolerance{ 0.1f };
    float m_connector_size_tolerance{ 0.f };

    float m_label_width{ 0.f };
    float m_control_width{ 200.f };
    double m_editing_window_width;
    bool  m_imperial_units{ false };

    float m_contour_width{ 0.4f };
    float m_cut_plane_radius_koef{ 1.5f };

    mutable std::vector<bool> m_selected; // which pins are currently selected
    int  m_selected_count{ 0 };

    GLSelectionRectangle m_selection_rectangle;

    std::vector<size_t> m_invalid_connectors_idxs;
    bool m_was_cut_plane_dragged { false };
    bool m_was_contour_selected { false };

    // Vertices of the groove used to detection if groove is valid
    std::vector<Vec3d> m_groove_vertices;

    class PartSelection {
    public:
        PartSelection() = default;
        PartSelection(const ModelObject* mo, const Transform3d& cut_matrix, int instance_idx, const Vec3d& center, const Vec3d& normal, const CommonGizmosDataObjects::ObjectClipper& oc);
        PartSelection(const ModelObject* mo, int instance_idx_in);
        ~PartSelection() { m_model.clear_objects(); }

        struct Part {
            GLModel glmodel;
            MeshRaycaster raycaster;
            bool selected;
            bool is_modifier;
        };

        void render(const Vec3d* normal, GLModel& sphere_model);
        bool toggle_selection(const Vec2d& mouse_pos);
        void turn_over_selection();
        ModelObject* model_object() { return m_model.objects.front(); }
        bool valid() const { return m_valid; }
        bool is_one_object() const;
        const std::vector<Part>& parts() const { return m_parts; }
        const std::vector<size_t>* get_ignored_contours_ptr() const { return (valid() ? &m_ignored_contours : nullptr); }

        std::vector<Cut::Part> get_cut_parts();

    private:
        Model m_model;
        int m_instance_idx;
        std::vector<Part> m_parts;
        bool m_valid = false;
        std::vector<std::pair<std::vector<size_t>, std::vector<size_t>>> m_contour_to_parts; // for each contour, there is a vector of parts above and a vector of parts below
        std::vector<size_t> m_ignored_contours; // contour that should not be rendered (the parts on both sides will both be parts of the same object)

        std::vector<Vec3d> m_contour_points;         // Debugging
        std::vector<std::vector<Vec3d>> m_debug_pts; // Debugging

        void add_object(const ModelObject* object);
    };

    PartSelection m_part_selection;

    // Contains all shortcuts in the format of {shortcut, description}, e.g. {alt + _L("Left mouse button"), _L("Part_selection")}
    std::vector<std::pair<wxString, wxString>> m_shortcuts_cut;
    // Contains all shortcuts in the format of {shortcut, description}, e.g. {alt + _L("Left mouse button"), _L("Part_selection")}
    std::vector<std::pair<wxString, wxString>> m_shortcuts_connector;

    enum class CutMode {
        cutPlanar
        , cutTongueAndGroove
        , cutShape
        //, cutGrig
        //,cutRadial
        //,cutModular
    };

    enum class CutConnectorMode {
        Auto
        , Manual
    };

    std::vector<std::string> m_modes;
    size_t m_mode{ size_t(CutMode::cutPlanar) };

    std::vector<std::string> m_shape_kinds;

    std::vector<std::string> m_connector_modes;
    CutConnectorMode m_connector_mode{ CutConnectorMode::Manual };

    std::vector<std::string> m_connector_types;
    CutConnectorType m_connector_type;

    std::vector<std::string> m_connector_styles;
    int m_connector_style;

    std::vector<std::string> m_connector_shapes;
    int m_connector_shape_id;

    std::vector<std::string> m_axis_names;

    std::map<std::string, wxString> m_part_orientation_names;

    std::map<std::string, std::string> m_labels_map;

public:
    GLGizmoCut3D(GLCanvas3D& parent, const std::string& icon_filename, unsigned int sprite_id);

    // --- control surface for the embedded MCP cut_gizmo tool (see OrcaMCPGizmoTools.cpp) ---
    int    gizmo_get_mode() const { return int(m_mode); }
    void   gizmo_set_mode(int mode);
    bool   gizmo_keep_upper() const { return m_keep_upper; }
    void   gizmo_set_keep_upper(bool keep) { m_keep_upper = keep; }
    bool   gizmo_keep_lower() const { return m_keep_lower; }
    void   gizmo_set_keep_lower(bool keep) { m_keep_lower = keep; }
    bool   gizmo_keep_as_parts() const { return m_keep_as_parts; }
    void   gizmo_set_keep_as_parts(bool keep) { m_keep_as_parts = keep; }
    // [ORCAPORT:CUT-4] BEGIN - split the parts of the cut result that do not touch each other
    bool   gizmo_split_disconnected() const { return m_split_disconnected; }
    void   gizmo_set_split_disconnected(bool split) { m_split_disconnected = split; }
    // [ORCAPORT:CUT-4] END
    // CUT-2 single-part cut: -1 = whole object, otherwise a MODEL_PART volume index.
    bool   gizmo_single_part() const { return is_single_part_cut(); }
    int    gizmo_cut_volume() const { return m_cut_volume_idxs.empty() ? -1 : m_cut_volume_idxs.front(); }
    void   gizmo_set_cut_volume(int part_index);
    // CUT-3 shaped cut: profile kind (0 circle, 1 square, 2 hexagon) and size in mm.
    int    gizmo_shape_kind() const { return m_shape_kind; }
    float  gizmo_shape_size() const { return m_shape_size; }
    bool   gizmo_shape_through() const { return m_shape_through; }
    float  gizmo_shape_depth() const { return m_shape_depth; }
    void   gizmo_set_shape(int kind, float size);
    void   gizmo_set_shape_through(bool through);
    void   gizmo_set_shape_depth(float depth);
    Vec3d  gizmo_plane_center() const { return m_plane_center; }
    Vec3d  gizmo_plane_normal() const { return m_cut_normal; }
    double gizmo_plane_offset() const { return m_cut_normal.dot(m_plane_center); }
    void   gizmo_set_plane_normal(const Vec3d& normal);
    void   gizmo_set_plane_center(const Vec3d& center);
    void   gizmo_flip_plane();     // swaps upper/lower
    void   gizmo_reset_plane();
    void   gizmo_apply();          // performs the cut with the current plane and options
    // HF-2 "Fill from above": adds the lowered slab above the cut plane as a positive MODEL_PART
    // volume. Does not cut. Reads the plane from m_plane_center / m_cut_normal (world space).
    bool   gizmo_fill_from_above_enabled() const { return m_fill_from_above; }
    void   gizmo_set_fill_from_above(bool on) { m_fill_from_above = on; }
    double gizmo_fill_offset() const { return m_fill_offset; }
    void   gizmo_set_fill_offset(double offset);
    void   gizmo_fill_from_above();
    bool   gizmo_pick_face_mode() const { return m_pick_face_mode; }
    // Aligns the cut plane to the face at a screen position (same path as the interactive pick).
    bool   gizmo_pick_face_at(const Vec2d& screen_pos) { return pick_face_at(screen_pos); }
    // Introspection for the MCP tool: the face under a screen point and the size of its coplanar
    // region (the hover highlight). Returns false if the ray missed the object.
    bool   gizmo_face_info_at(const Vec2d& screen_pos, int& facet, int& region_facets, Vec3d& normal);

    std::string get_tooltip() const override;
    bool unproject_on_cut_plane(const Vec2d& mouse_pos, Vec3d& pos, Vec3d& pos_world, bool respect_contours = true);
    bool gizmo_event(SLAGizmoEventType action, const Vec2d& mouse_position, bool shift_down, bool alt_down, bool control_down);

    bool is_in_editing_mode() const override { return m_connectors_editing; }
    bool is_selection_rectangle_dragging() const override { return m_selection_rectangle.is_dragging(); }
    bool is_looking_forward() const;

    // The face highlight follows the cursor, so the rendered frame must not be reused from cache.
    bool render_follows_cursor() const override { return get_state() == On && m_pick_face_mode; }

    /// <summary>
    /// Drag of plane
    /// </summary>
    /// <param name="mouse_event">Keep information about mouse click</param>
    /// <returns>Return True when use the information otherwise False.</returns>
    bool on_mouse(const wxMouseEvent &mouse_event) override;

    void shift_cut(double delta);
    void rotate_vec3d_around_plane_center(Vec3d&vec);
    void put_connectors_on_cut_plane(const Vec3d& cp_normal, double cp_offset);
    void update_clipper();
    void invalidate_cut_plane();

    BoundingBoxf3   bounding_box() const;
    BoundingBoxf3   transformed_bounding_box(const Vec3d& plane_center, const Transform3d& rotation_m = Transform3d::Identity()) const;

protected:
    bool               on_init() override;
    void               on_load(cereal::BinaryInputArchive&ar) override;
    void               on_save(cereal::BinaryOutputArchive&ar) const override;
    std::string        on_get_name() const override;
    void               on_set_state() override;
    CommonGizmosDataID on_get_requirements() const override;
    void               on_set_hover_id() override;
    bool               on_is_activable() const override;
    bool               on_is_selectable() const override;
    Vec3d              mouse_position_in_local_plane(GrabberID axis, const Linef3&mouse_ray) const;
    void               dragging_grabber_move(const GLGizmoBase::UpdateData &data);
    void               dragging_grabber_rotation(const GLGizmoBase::UpdateData &data);
    void               dragging_connector(const GLGizmoBase::UpdateData &data);
    void               on_dragging(const UpdateData&data) override;
    void               on_start_dragging() override;
    void               on_stop_dragging() override;
    void               on_render() override;

    void render_debug_input_window(float x);
    void unselect_all_connectors();
    void select_all_connectors();
    void apply_selected_connectors(std::function<void(size_t idx)> apply_fn);
    void render_connectors_input_window(CutConnectors &connectors, float x, float y, float bottom_limit);
    void render_build_size();
    void reset_cut_plane();
    void set_connectors_editing(bool connectors_editing);
    void flip_cut_plane();
    bool is_mouse_over_selected_object(const Vec2d& mouse_pos) const;
    void process_contours();
    void reset_cut_by_contours();
    void render_flip_plane_button(bool disable_pred = false);
    void add_vertical_scaled_interval(float interval);
    void add_horizontal_scaled_interval(float interval);
    void add_horizontal_shift(float shift);
    void render_color_marker(float size, const ImU32& color);
    void render_groove_two_float_input(const std::string &label, float &in_val, const float &init_val, float &in_tolerance);
    void render_groove_float_input(const std::string &label, float &in_val, const float &init_val, const bool disabled);
    void render_groove_angle_input(const std::string &label, float &in_val, const float &init_val, float min_val, float max_val);
    void render_groove_int_input(const std::string& label, int& in_val, const int& init_val, int min_val, int max_val);
    bool render_angle_input(const std::string& label, float& in_val, const float& init_val, float min_val, float max_val);
    void render_snap_specific_input(const std::string& label, const wxString& tooltip, float& in_val, const float& init_val, const float min_val, const float max_val);
    void render_cut_plane_input_window(CutConnectors &connectors, float x, float y, float bottom_limit);
    void init_input_window_data(CutConnectors &connectors);
    void render_input_window_warning() const;
    bool add_connector(CutConnectors&connectors, const Vec2d&mouse_position);
    bool delete_selected_connectors(CutConnectors&connectors);
    void select_connector(int idx, bool select);
    bool is_selection_changed(bool alt_down, bool shift_down);
    void process_selection_rectangle(CutConnectors &connectors);

    virtual void on_register_raycasters_for_picking() override;
    virtual void on_unregister_raycasters_for_picking() override;
    void update_raycasters_for_picking();
    void set_volumes_picking_state(bool state);
    void update_raycasters_for_picking_transform();

    void update_plane_model();

    void on_render_input_window(float x, float y, float bottom_limit) override;
    void render_tooltip_button(float x, float y);

    bool wants_enter_leave_snapshots() const override       { return true; }
    std::string get_gizmo_entering_text() const override    { return _u8L("Entering Cut gizmo"); }
    std::string get_gizmo_leaving_text() const override     { return _u8L("Leaving Cut gizmo"); }
    std::string get_action_snapshot_name() const override   { return _u8L("Cut gizmo editing"); }

    void data_changed(bool is_serializing) override; 
    Transform3d get_cut_matrix(const Selection& selection);

private:
    void set_center(const Vec3d&center, bool update_tbb = false);
    void switch_to_mode(size_t new_mode);
    bool render_cut_mode_combo();
    bool render_double_input(const std::string& label, double& value_in);
    bool render_slider_two_input(const std::string& label, float& value_in, float& tolerance_in, float min_val = -0.1f, float max_tolerance = -0.1f);
    bool render_slider_input(const std::string& label, float& value_in, float min_val = -0.1f, float max_val = 100.f);
    void render_move_center_input(int axis);
    void render_connect_mode_radio_button(CutConnectorMode mode);
    bool render_reset_button(const std::string& label_id, const std::string& tooltip) const;
    bool render_connect_type_radio_button(CutConnectorType type);
    bool is_outside_of_cut_contour(size_t idx, const CutConnectors& connectors, const Vec3d cur_pos);
    bool is_conflict_for_connector(size_t idx, const CutConnectors& connectors, const Vec3d cur_pos);
    void render_connectors();

    bool can_perform_cut() const;
    bool has_valid_groove() const;
    bool has_valid_contour() const;
    void apply_connectors_in_model(ModelObject* mo, int &dowels_count);
    bool cut_line_processing() const;
    void discard_cut_line_processing();

    void apply_color_clip_plane_colors();
    void render_cut_plane();
    // The shaped cut builds this closed prism in cut space (see make_cookie_cutter) and splits the
    // object with a mesh boolean. The half-height is derived from the object's extent along the
    // cut normal so the prism always pierces it.
    indexed_triangle_set make_cut_shape() const;
    // Half-height of a cutter that pierces the object along the cut normal (with a margin).
    double shape_half_height() const;
    // Rebuilds the cutter prism used as the shape picker (m_plane) and re-registers its raycaster,
    // so the solid can be clicked and dragged directly.
    void rebuild_shape_cutter();
    void render_shape_outline();
    // Translucent overlay marking the part(s) the shaped cut will act on.
    void render_shape_highlight();
    static void render_model(GLModel& model, const ColorRGBA& color, Transform3d view_model_matrix);
    void render_line(GLModel& line_model, const ColorRGBA& color, Transform3d view_model_matrix, float width);
    void render_rotation_snapping(GrabberID axis, const ColorRGBA& color);
    void render_grabber_connection(const ColorRGBA& color, Transform3d view_matrix, double line_len_koef = 1.0);
    void render_cut_plane_grabbers();
    void render_cut_line();
    void perform_cut(const Selection&selection);
    void set_center_pos(const Vec3d&center_pos, bool update_tbb = false);
    void update_bb();
    void init_picking_models();
    void init_rendering_items();
    void render_clipper_cut();
    void clear_selection();
    void reset_connectors();
    void init_connector_shapes();
    void update_connector_shape();
    void validate_connector_settings();
    bool process_cut_line(SLAGizmoEventType action, const Vec2d& mouse_position);
    void check_and_update_connectors_state();

    // Aligns the cut-plane normal (from a face) and places its center. Used by face picking and MCP.
    void apply_plane_orientation(const Vec3d& normal, const Vec3d& center);
    // Raycasts the selected object and returns the closest visible volume, its model volume, the
    // hit facet and the hit point (world space). Returns false if the ray did not hit the object.
    bool raycast_object_face(const Vec2d& mouse_position, const GLVolume*& volume, const ModelVolume*& mv, size_t& facet, Vec3d& hit_world);
    // Aligns the cut plane to the facet under the mouse. Returns false if the ray missed.
    bool pick_face_at(const Vec2d& mouse_position);
    // Facets coplanar with `facet` (same component-wise normal as the measure tool's plane
    // grouping), reached by edge adjacency. Caches the per-volume normals/adjacency.
    std::vector<int> coplanar_region(const ModelVolume* mv, size_t facet);
    // Hover highlight of the flat face under the cursor while in pick-face mode.
    void update_face_highlight();
    void build_face_highlight(const ModelVolume* mv, size_t facet);
    void render_face_highlight();

    void toggle_model_objects_visibility();

    // True when exactly one MODEL_PART volume (not a modifier/connector) of a multi-part object is
    // selected. Drives whether the Cut tool cuts a single part.
    bool is_single_model_part_selection() const;
    // Derives m_cut_volume_idxs from the current selection (empty when the whole object is selected).
    void update_cut_volume_idxs();

    std::vector<Vec3i32> offset_indices(const std::vector<Vec3i32>& base_indices, size_t vo);
    indexed_triangle_set its_make_groove_plane();

    indexed_triangle_set get_connector_mesh(CutConnectorAttributes connector_attributes);
    void apply_cut_connectors(ModelObject* mo, const std::string& connector_name);
};

// What Perform cut does to the cut object's cut id before it cuts, and to the model's other pieces of the same cut after
// it, which a cut made from arguments (Ops::cut_object()) does as well.
void update_object_cut_id(CutObjectBase& cut_id, ModelObjectCutAttributes attributes, const int dowels_count);
void synchronize_model_after_cut(Model& model, const CutObjectBase& cut_id);

} // namespace GUI
} // namespace Slic3r

#endif // slic3r_GLGizmoCut_hpp_
