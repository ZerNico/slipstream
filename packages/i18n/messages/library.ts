/**
 * Messages for Recordings: the library, scheduled, problems, collections and the recording detail. English is the source; German follows each key. A key that takes
 * parameters needs a sample, so the catalogue test renders it in both languages.
 */
import type { Formatters } from "../src/format.ts";
import type { Weekday } from "./weekday.ts";
import { defineArea, sampleEnd, sampleStart, weekdayShortDe } from "./area.ts";

type F = Formatters;

/** Weekdays as the day pills write them ("Mon 23"). */
const weekdayPillEn: Readonly<Record<Weekday, string>> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

/**
 * "Snooker, Darts and 2 more": each title once, the first three named, the rest counted
 * (the "also move similar ones" prompt).
 */
const namesWithMore = (
  titles: readonly string[],
  f: F,
  more: { readonly one: string; readonly other: string },
): string => {
  const unique = [...new Set(titles)];
  const named = unique.slice(0, 3);
  const rest = unique.length - named.length;
  return f.list(rest === 0 ? named : [...named, f.plural(rest, more)]);
};

/** The library area of the catalogue. */
export const library = defineArea({
  en: {
    library_delete_collection_text: "The recordings stay and are sorted automatically again.",
    library_delete_collection_title: (p: { name: string }) => `Delete “${p.name}”?`,
    library_delete_collection: "Delete collection",
    library_card_missing: (p: { seconds: number }, f: F) => `${f.duration(p.seconds)} missing`,
    library_storage_free: (p: { free: string }) => `${p.free} free`,
    recordings_view_label: "Group by",
    recordings_filter_label: "Show",
    recordings_upcoming_empty: "Nothing scheduled",
    recordings_protected: "Kept forever",
    problem_unreachable: (p: { from: Date; to: Date; retries: number }, f: F) =>
      f.plural(p.retries, {
        zero: `The source was unreachable ${f.timeRange(p.from, p.to)}.`,
        one: `The source was unreachable ${f.timeRange(p.from, p.to)}. Slipstream retried once.`,
        other: `The source was unreachable ${f.timeRange(p.from, p.to)}. Slipstream retried # times.`,
      }),
    problem_limit: (p: { from: Date; to: Date }, f: F) =>
      `Every stream the source allows was busy ${f.timeRange(p.from, p.to)}.`,
    problem_no_data: "The source sent no picture for the whole slot.",
    problem_gap: (p: { seconds: number; from: Date; to: Date }, f: F) =>
      `Missing ${f.duration(p.seconds)} (${f.timeRange(p.from, p.to)}). Source unreachable, reconnected automatically.`,
    problem_missing_total: (p: { gaps: number; seconds: number }, f: F) =>
      f.plural(p.gaps, {
        one: `# gap, ${f.duration(p.seconds)} missing.`,
        other: `# gaps, ${f.duration(p.seconds)} missing in total.`,
      }),
    conflict_end_other: (p: { title: string; at: Date }, f: F) =>
      `End ${p.title} at ${f.time(p.at)}`,
    path_other: "Other",
    path_films: "Films",
    path_season: (p: { season: number }, f: F) => `Season ${f.number(p.season)}`,
    path_episode: (p: { episode: number; subtitle?: string }, f: F) =>
      p.subtitle === undefined
        ? `Episode ${f.number(p.episode)}`
        : `Episode ${f.number(p.episode)} · ${p.subtitle}`,
    path_month: (p: { year: number; month: number }, f: F) =>
      new Intl.DateTimeFormat(f.tag, { month: "long", year: "numeric", timeZone: "UTC" }).format(
        Date.UTC(p.year, p.month - 1, 1),
      ),
    path_airing: (p: { start: Date }, f: F) => `${f.day(p.start)}, ${f.time(p.start)}`,
    path_film: (p: { title: string; year?: number }) =>
      p.year === undefined ? p.title : `${p.title} (${p.year})`,
    move_no_collection: "Where the matchers put it",
    move_done: (p: { name: string }) => `Moved to "${p.name}".`,
    similar_title: (p: { count: number; name: string }, f: F) =>
      f.plural(p.count, {
        one: `Move 1 similar recording to "${p.name}" too?`,
        other: `Move # similar recordings to "${p.name}" too?`,
      }),
    similar_names: (p: { titles: readonly string[] }, f: F) =>
      namesWithMore(p.titles, f, { one: "1 more", other: "# more" }),
    similar_move: "Move",
    similar_not_now: "Not now",
    similar_moved: (p: { count: number; name: string }, f: F) =>
      f.plural(p.count, {
        one: `Moved 1 similar recording to "${p.name}".`,
        other: `Moved # similar recordings to "${p.name}".`,
      }),
    library_tabs_label: "Recordings sections",
    library_group_shows_short: "Shows",
    library_count: (p: { count: number }, f: F) => f.number(p.count),
    library_collections: "Collections",
    library_new_collection: "New collection",
    library_shows: "Shows & films",
    library_tile_count: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "# recording", other: "# recordings" }),
    library_tile_new: (p: { count: number }, f: F) => `${f.number(p.count)} new`,
    library_kind_collection: "Collection",
    library_no_match_title: (p: { query: string }) => `Nothing matches “${p.query}”`,
    library_clear_filters: "Clear filters",
    library_card_since: (p: { channel: string; clock: string; by: string }) =>
      `${p.channel} · since ${p.clock} · ${p.by}`,
    library_card_day: (p: { channel: string; day: string }) => `${p.channel} · ${p.day}`,
    library_by_series: "Series recording",
    library_from_series: "From series recording",
    library_badge_failed: "Failed",
    library_card_recording: (p: { title: string }) => `${p.title}, recording now`,
    library_error_title: "Recordings didn't load",
    library_day_pill: (p: { weekday: Weekday; day: number; today: boolean }, f: F) =>
      `${p.today ? "Today" : weekdayPillEn[p.weekday]} ${f.number(p.day)}`,
    library_row_details: (p: { title: string }) => `Details: ${p.title}`,
    library_row_series: (p: { name: string }) => `Series recording: ${p.name}`,
    library_row_sub: (p: { channel: string; by: string }) => `${p.channel} · ${p.by}`,
    library_resolve_intro: (p: { count: number; from: Date; to: Date; capacity: number }, f: F) =>
      `These ${f.number(p.count)} overlap from ${f.time(p.from)} to ${f.time(p.to)}, but only ${f.number(p.capacity)} can record at once. Choose one to give way:`,
    library_resolve_intro_free: (p: { count: number; from: Date; to: Date; free: number }, f: F) =>
      `These ${f.number(p.count)} overlap from ${f.time(p.from)} to ${f.time(p.to)}, but ${f.plural(p.free, { zero: "no stream is free then", one: "only # stream is free then", other: "only # streams are free then" })}. Choose one to give way:`,
    library_resolve_intro_plain: (p: { count: number; from: Date; to: Date }, f: F) =>
      `These ${f.number(p.count)} overlap from ${f.time(p.from)} to ${f.time(p.to)} and not all of them can record. Choose one to give way:`,
    library_resolve_skip: (p: { title: string }) => `Skip ${p.title}`,
    library_resolve_skip_detail: (p: { start: Date; end: Date }, f: F) =>
      f.timeRange(p.start, p.end),
    library_resolve_end_detail: (p: { keeps: number; of: number }, f: F) =>
      `keeps ${f.number(p.keeps)} of ${f.number(p.of)} min extra time`,
    library_resolve_shorten: "Shorten",
    library_skipped_toast: (p: { title: string }) => `Skipped ${p.title}`,
    library_shortened_toast: (p: { title: string; at: Date }, f: F) =>
      `${p.title} now ends at ${f.time(p.at)}`,
    library_problems_none: "Nothing needs attention",
    library_failed_title: (p: { title: string }) => `${p.title} failed`,
    library_incomplete_title: (p: { title: string }) => `${p.title} is incomplete`,
    library_watch_anyway: "Watch anyway",
    library_crumbs_label: "Breadcrumb",
    library_group_stats: (p: { count: number; fresh: number }, f: F) =>
      `${f.plural(p.count, { one: "# recording", other: "# recordings" })} · ${f.number(p.fresh)} new`,
    library_edit_collection: "Edit collection",
    library_make_collection: "Make it a collection",
    library_season_label: "Season",
    library_scheduled_card: (p: { when: string }) => `Scheduled · ${p.when}`,
    library_season_empty: (p: { season: string }) => `No recordings from ${p.season}`,
    library_session_sub: (p: { day: string; clock: string; length: string }) =>
      `${p.day} ${p.clock} · ${p.length}`,
    library_group_missing: "Nothing is here any more",
    library_back_to_recordings: "Back to Recordings",
    library_collection_missing: "This collection no longer exists",
    library_part_year: "Year",
    library_part_event: "Event",
    library_part_programme: "Programme",
    library_part_subtitle: "Episode title",
    library_part_show: "Show",
    library_part_episode: "Episode",
    library_part_date: "Date",
    library_part_title: "Title",
    library_protect: "Keep forever",
    library_unprotect: "Don't keep forever",
    library_protected_toast: "Kept forever. Clean-up won't delete it.",
    library_unprotected_toast: "No longer kept forever.",
    library_more: "More actions",
    library_card_more: (p: { title: string }) => `More actions: ${p.title}`,
    library_add_to_collection: "Add to collection…",
    library_move: "Move…",
    library_move_title: "Move to collection",
    library_new_from_this: "New collection from this…",
    library_mark_watched: "Mark as watched",
    library_marked_watched: "Marked as watched",
    library_delete_ask: "Delete…",
    library_delete_question: (p: { size: string }) => `Delete this recording? Frees ${p.size}.`,
    library_keep: "Keep",
    library_deleted: (p: { title: string }) => `Deleted ${p.title}`,
    library_problem_failed: "Recording failed",
    library_problem_incomplete: "Recording incomplete",
    library_fact_recorded_by: "Recorded by",
    library_fact_exported: "Saved as",
    library_fact_will_record_by: "Will record by",
    library_starts: (p: { day: string; start: Date }, f: F) =>
      `Starts ${p.day} · ${f.time(p.start)}`,
    library_aired: (p: { day: string; start: Date; end: Date }, f: F) =>
      `${p.day} · ${f.time(p.start)}–${f.time(p.end)}`,
    library_length_so_far: (p: { soFar: string; of: string }) => `so far ${p.soFar} of ${p.of}`,
    library_recorded_by: (p: { how: string; person: string }) => `${p.how} · ${p.person}`,
    library_keep_until_deleted: "Until deleted",
    library_keep_everything: "Keeps everything",
    library_keep_newest_events: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Keeps the newest event", other: "Keeps the newest # events" }),
    library_keep_newest: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Keeps the newest one", other: "Keeps the newest #" }),
    library_keep_days: (p: { days: number }, f: F) =>
      f.plural(p.days, { one: "Keeps # day", other: "Keeps # days" }),
    library_keep_current: "Its current setting",
    library_export_when_ends: "When the recording ends, as",
    library_missing_title: "This recording is gone",
    library_editor_name_placeholder: "e.g. Formel 1",
    library_editor_add_channel: "+ Add channel",
    library_editor_starts: "Title starts with",
    library_editor_label: "Has label",
    library_editor_layout: "Layout",
    library_editor_example: "Example title from your library",
    library_editor_path: "Group path",
    library_editor_add_part: "Part",
    library_editor_becomes: (p: { path: string }) => `Becomes ${p.path}`,
    library_editor_layout_empty:
      "Add what belongs in it first. The layout then shows a real title from your library.",
    library_editor_keep: "Keep",
    library_editor_retention: "Retention",
    library_editor_overlap: (p: { name: string; count: number }, f: F) =>
      f.plural(p.count, {
        one: `Shares # recording with ${p.name}. The more specific collection keeps it.`,
        other: `Shares # recordings with ${p.name}. The more specific collection keeps them.`,
      }),
    library_editor_preview: "Preview",
    library_editor_placed: (p: { count: number }, f: F) => `${f.number(p.count)} placed`,
    library_editor_nothing:
      "Nothing in your library matches yet. New recordings that match will land here.",
    library_editor_elsewhere: (p: { count: number; name: string }, f: F) =>
      f.plural(p.count, {
        one: `# more matches but stays in ${p.name}.`,
        other: `# more match but stay in ${p.name}.`,
      }),
    library_editor_create: "Create collection",
    library_editor_save: "Save collection",
    library_editor_name_needed: "Give the collection a name.",
    library_editor_criteria_needed: "Add a title start, a category or a label.",
    library_editor_admin_only: "Only an admin can change collections.",
    library_created: (p: { name: string }) => `Collection created: ${p.name}`,
    library_saved: (p: { name: string }) => `Saved ${p.name}`,
    library_save_failed: "Couldn't save the collection",
    library_action_failed: "That didn't work. Try again in a moment.",
    library_title_scheduled: "Scheduled",
    library_title_recording: "Recording",
    library_editor_advanced: "Advanced: what belongs here",
    library_editor_follows: (p: { name: string; summary: string }) =>
      `Follows the series recording “${p.name}”: ${p.summary}`,
    library_editor_unlink: "Use its own conditions instead",
    library_editor_unlinked: (p: { name: string }) => `${p.name} now has its own conditions`,
    library_editor_follows_conflict:
      "This collection follows a series recording. Use its own conditions first, then change them.",
    library_follows_any_channel: "any channel",
    library_follows_starts: (p: { values: readonly string[] }, f: F) =>
      `titles starting with ${f.list(p.values.map((value) => `“${value}”`))}`,
    library_follows_contains: (p: { values: readonly string[] }, f: F) =>
      `titles containing ${f.list(p.values.map((value) => `“${value}”`))}`,
    library_follows_exactly: (p: { values: readonly string[] }, f: F) =>
      `titles ${f.list(p.values.map((value) => `“${value}”`))}`,
    library_follows_regex: "titles matching a pattern",
    library_follows_category: (p: { values: readonly string[] }, f: F) =>
      `category ${f.list(p.values)}`,
    library_rerun_gaps: (p: { day: string; start: Date }, f: F) =>
      `Recording the repeat ${p.day}, ${f.time(p.start)}`,
    library_rerun_looking: (p: { day: string }) => `Looking for a repeat until ${p.day}`,
    library_rerun_none: "No repeat found",
    library_rerun_kept: "Repeat recorded too",
    library_rerun_protected: "Kept because it is protected",
    library_replaces: (p: { day: string }) =>
      `Replaces the recording from ${p.day}, which had gaps`,
    library_keep_original: "Keep the original",
    library_kept_original: "Both recordings stay",
    library_replaced: (p: { title: string; day: string }) =>
      `${p.title} replaced by the repeat from ${p.day}`,
    library_delete_record_again: "Delete, record it again when repeated",
    library_delete_stop_looking: "Delete and stop looking for a repeat",
    library_record_repeat: (p: { day: string; start: Date }, f: F) =>
      `Record the repeat (${p.day}, ${f.time(p.start)})`,
    library_recording_repeat: (p: { title: string }) => `Recording the repeat of ${p.title}`,
    // Recordings
    recordings_search: "Search recordings",
    recordings_tab_library: "Library",
    recordings_tab_problems: "Problems",
    recordings_count: (p: { count: number }, f: F) =>
      f.plural(p.count, { zero: "No recordings", one: "# recording", other: "# recordings" }),
    recordings_group_collections: "Collections & shows",
    recordings_group_channel: "By channel",
    recordings_group_date: "By date",
    recordings_filter_all: "All",
    recordings_filter_unwatched: "Unwatched",
    recordings_filter_mine: "Mine",
    recordings_recording_now: "Recording now",
    recordings_time_left: (p: { seconds: number }, f: F) => `${f.duration(p.seconds)} left`,
    recordings_slot: (p: { start: Date; end: Date }, f: F) =>
      `${f.day(p.start)} · ${f.timeRange(p.start, p.end)}`,
    recordings_by_hand: "By hand",
    recordings_empty: "No recordings yet",
    recordings_empty_hint: "Pick a programme in the guide and press Record.",
    recordings_empty_hint_tv: "Pick a programme in the guide and hold OK to record it.",
    recordings_padding: (p: { beforeSeconds: number; afterSeconds: number }, f: F) =>
      `${f.duration(p.beforeSeconds)} early · ${f.duration(p.afterSeconds)} after, in case it runs over`,
    tv_library_unwatched_empty: "You have watched everything",
    // Offer to group a name that appears in several places (guide, library, series, TV)
    offer_title: (p: { name: string; count: number }, f: F) =>
      `“${p.name}” is in ${f.number(p.count)} places. Group it?`,
    offer_name: "Collection name",
    offer_group: "Group them",
    offer_decline: "No thanks",
    offer_done: (p: { name: string }) => `Grouped as “${p.name}”`,
    // When something starts, on cards and lines (whenLabel): day is the pill's.
    when_today: (p: { start: Date }, f: F) => `Today ${f.time(p.start)}`,
    when_tomorrow: (p: { start: Date }, f: F) => `Tomorrow ${f.time(p.start)}`,
    when_later: (p: { day: string; start: Date }, f: F) => `${p.day} ${f.time(p.start)}`,
  },
  de: {
    library_delete_collection_text: "Die Aufnahmen bleiben und werden wieder automatisch sortiert.",
    library_delete_collection_title: (p) => `„${p.name}“ löschen?`,
    library_delete_collection: "Sammlung löschen",
    library_card_missing: (p, f) => `${f.duration(p.seconds)} fehlen`,
    library_storage_free: (p) => `${p.free} frei`,
    recordings_view_label: "Gruppieren nach",
    recordings_filter_label: "Zeigen",
    recordings_upcoming_empty: "Nichts geplant",
    recordings_protected: "Wird behalten",
    problem_unreachable: (p, f) =>
      f.plural(p.retries, {
        zero: `Die Quelle war ${f.timeRange(p.from, p.to)} nicht erreichbar.`,
        one: `Die Quelle war ${f.timeRange(p.from, p.to)} nicht erreichbar. Slipstream hat es einmal erneut versucht.`,
        other: `Die Quelle war ${f.timeRange(p.from, p.to)} nicht erreichbar. Slipstream hat es #-mal erneut versucht.`,
      }),
    problem_limit: (p, f) =>
      `Alle Streams, die die Quelle erlaubt, waren ${f.timeRange(p.from, p.to)} belegt.`,
    problem_no_data: "Die Quelle hat im ganzen Zeitraum kein Bild gesendet.",
    problem_gap: (p, f) =>
      `${f.duration(p.seconds)} fehlen (${f.timeRange(p.from, p.to)}). Quelle nicht erreichbar, automatisch neu verbunden.`,
    problem_missing_total: (p, f) =>
      f.plural(p.gaps, {
        one: `# Lücke, es fehlen ${f.duration(p.seconds)}.`,
        other: `# Lücken, insgesamt fehlen ${f.duration(p.seconds)}.`,
      }),
    conflict_end_other: (p, f) => `${p.title} um ${f.time(p.at)} beenden`,
    path_other: "Sonstiges",
    path_films: "Filme",
    path_season: (p, f) => `Staffel ${f.number(p.season)}`,
    path_episode: (p, f) =>
      p.subtitle === undefined
        ? `Folge ${f.number(p.episode)}`
        : `Folge ${f.number(p.episode)} · ${p.subtitle}`,
    path_month: (p, f) =>
      new Intl.DateTimeFormat(f.tag, { month: "long", year: "numeric", timeZone: "UTC" }).format(
        Date.UTC(p.year, p.month - 1, 1),
      ),
    path_airing: (p, f) => `${f.day(p.start)}, ${f.time(p.start)}`,
    path_film: (p) => (p.year === undefined ? p.title : `${p.title} (${p.year})`),
    move_no_collection: "Wo die Filter sie einordnen",
    move_done: (p) => `In „${p.name}“ verschoben.`,
    similar_title: (p, f) =>
      f.plural(p.count, {
        one: `Auch 1 ähnliche Aufnahme in „${p.name}“ verschieben?`,
        other: `Auch # ähnliche Aufnahmen in „${p.name}“ verschieben?`,
      }),
    similar_names: (p, f) => namesWithMore(p.titles, f, { one: "1 weitere", other: "# weitere" }),
    similar_move: "Verschieben",
    similar_not_now: "Jetzt nicht",
    similar_moved: (p, f) =>
      f.plural(p.count, {
        one: `1 ähnliche Aufnahme in „${p.name}“ verschoben.`,
        other: `# ähnliche Aufnahmen in „${p.name}“ verschoben.`,
      }),
    library_tabs_label: "Bereiche der Aufnahmen",
    library_group_shows_short: "Sendungen",
    library_count: (p, f) => f.number(p.count),
    library_collections: "Sammlungen",
    library_new_collection: "Neue Sammlung",
    library_shows: "Sendungen & Filme",
    library_tile_count: (p, f) => f.plural(p.count, { one: "# Aufnahme", other: "# Aufnahmen" }),
    library_tile_new: (p, f) => `${f.number(p.count)} neu`,
    library_kind_collection: "Sammlung",
    library_no_match_title: (p) => `Nichts passt zu „${p.query}“`,
    library_clear_filters: "Filter zurücksetzen",
    library_card_since: (p) => `${p.channel} · seit ${p.clock} · ${p.by}`,
    library_card_day: (p) => `${p.channel} · ${p.day}`,
    library_by_series: "Serienaufnahme",
    library_from_series: "Aus der Serienaufnahme",
    library_badge_failed: "Fehlgeschlagen",
    library_card_recording: (p) => `${p.title}, wird gerade aufgenommen`,
    library_error_title: "Die Aufnahmen konnten nicht geladen werden",
    library_day_pill: (p, f) =>
      `${p.today ? "Heute" : weekdayShortDe[p.weekday]} ${f.number(p.day)}`,
    library_row_details: (p) => `Details: ${p.title}`,
    library_row_series: (p) => `Serienaufnahme: ${p.name}`,
    library_row_sub: (p) => `${p.channel} · ${p.by}`,
    library_resolve_intro: (p, f) =>
      `Diese ${f.number(p.count)} überschneiden sich von ${f.time(p.from)} bis ${f.time(p.to)}, aber nur ${f.number(p.capacity)} können gleichzeitig aufnehmen. Wähle, was weichen soll:`,
    library_resolve_intro_free: (p, f) =>
      `Diese ${f.number(p.count)} überschneiden sich von ${f.time(p.from)} bis ${f.time(p.to)}, aber ${f.plural(p.free, { zero: "dann ist kein Stream frei", one: "dann ist nur # Stream frei", other: "dann sind nur # Streams frei" })}. Wähle, was weichen soll:`,
    library_resolve_intro_plain: (p, f) =>
      `Diese ${f.number(p.count)} überschneiden sich von ${f.time(p.from)} bis ${f.time(p.to)} und nicht alle können aufnehmen. Wähle, was weichen soll:`,
    library_resolve_skip: (p) => `${p.title} überspringen`,
    library_resolve_skip_detail: (p, f) => f.timeRange(p.start, p.end),
    library_resolve_end_detail: (p, f) =>
      `behält ${f.number(p.keeps)} von ${f.number(p.of)}\u00A0Min. Nachlauf`,
    library_resolve_shorten: "Kürzen",
    library_skipped_toast: (p) => `${p.title} übersprungen`,
    library_shortened_toast: (p, f) => `${p.title} endet jetzt um ${f.time(p.at)}`,
    library_problems_none: "Alles in Ordnung",
    library_failed_title: (p) => `${p.title} ist fehlgeschlagen`,
    library_incomplete_title: (p) => `${p.title} ist unvollständig`,
    library_watch_anyway: "Trotzdem ansehen",
    library_crumbs_label: "Brotkrumen",
    library_group_stats: (p, f) =>
      `${f.plural(p.count, { one: "# Aufnahme", other: "# Aufnahmen" })} · ${f.number(p.fresh)} neu`,
    library_edit_collection: "Sammlung bearbeiten",
    library_make_collection: "Zur Sammlung machen",
    library_season_label: "Staffel",
    library_scheduled_card: (p) => `Geplant · ${p.when}`,
    library_season_empty: (p) => `Keine Aufnahmen aus ${p.season}`,
    library_session_sub: (p) => `${p.day} ${p.clock} · ${p.length}`,
    library_group_missing: "Hier ist nichts mehr",
    library_back_to_recordings: "Zurück zu den Aufnahmen",
    library_collection_missing: "Diese Sammlung gibt es nicht mehr",
    library_part_year: "Jahr",
    library_part_event: "Event",
    library_part_programme: "Sendung",
    library_part_subtitle: "Folgentitel",
    library_part_show: "Sendereihe",
    library_part_episode: "Folge",
    library_part_date: "Datum",
    library_part_title: "Titel",
    library_protect: "Dauerhaft behalten",
    library_unprotect: "Nicht mehr dauerhaft behalten",
    library_protected_toast: "Wird dauerhaft behalten. Das Aufräumen löscht sie nicht.",
    library_unprotected_toast: "Wird nicht mehr dauerhaft behalten.",
    library_more: "Weitere Aktionen",
    library_card_more: (p) => `Weitere Aktionen: ${p.title}`,
    library_add_to_collection: "Zu Sammlung hinzufügen…",
    library_move: "Verschieben…",
    library_move_title: "In Sammlung verschieben",
    library_new_from_this: "Neue Sammlung daraus…",
    library_mark_watched: "Als gesehen markieren",
    library_marked_watched: "Als gesehen markiert",
    library_delete_ask: "Löschen…",
    library_delete_question: (p) => `Diese Aufnahme löschen? Gibt ${p.size} frei.`,
    library_keep: "Behalten",
    library_deleted: (p) => `${p.title} gelöscht`,
    library_problem_failed: "Aufnahme fehlgeschlagen",
    library_problem_incomplete: "Aufnahme unvollständig",
    library_fact_recorded_by: "Aufgenommen von",
    library_fact_exported: "Gespeichert als",
    library_fact_will_record_by: "Nimmt auf über",
    library_starts: (p, f) => `Beginnt ${p.day} · ${f.time(p.start)}`,
    library_aired: (p, f) => `${p.day} · ${f.time(p.start)}–${f.time(p.end)}`,
    library_length_so_far: (p) => `bisher ${p.soFar} von ${p.of}`,
    library_recorded_by: (p) => `${p.how} · ${p.person}`,
    library_keep_until_deleted: "Bis zum Löschen",
    library_keep_everything: "Behält alles",
    library_keep_newest_events: (p, f) =>
      f.plural(p.count, { one: "Behält das neueste Event", other: "Behält die neuesten # Events" }),
    library_keep_newest: (p, f) =>
      f.plural(p.count, { one: "Behält die neueste", other: "Behält die neuesten #" }),
    library_keep_days: (p, f) => f.plural(p.days, { one: "Behält # Tag", other: "Behält # Tage" }),
    library_keep_current: "Ihre aktuelle Einstellung",
    library_export_when_ends: "Wenn die Aufnahme endet, als",
    library_missing_title: "Diese Aufnahme gibt es nicht mehr",
    library_editor_name_placeholder: "z. B. Formel 1",
    library_editor_add_channel: "+ Sender hinzufügen",
    library_editor_starts: "Titel beginnt mit",
    library_editor_label: "Hat Markierung",
    library_editor_layout: "Ordnung",
    library_editor_example: "Beispieltitel aus deiner Bibliothek",
    library_editor_path: "Gruppenpfad",
    library_editor_add_part: "Teil",
    library_editor_becomes: (p) => `Wird zu ${p.path}`,
    library_editor_layout_empty:
      "Leg zuerst fest, was hineingehört. Die Ordnung zeigt dann einen echten Titel aus deiner Bibliothek.",
    library_editor_keep: "Aufbewahrung",
    library_editor_retention: "Aufbewahren",
    library_editor_overlap: (p, f) =>
      f.plural(p.count, {
        one: `Teilt # Aufnahme mit ${p.name}. Die genauere Sammlung behält sie.`,
        other: `Teilt # Aufnahmen mit ${p.name}. Die genauere Sammlung behält sie.`,
      }),
    library_editor_preview: "Vorschau",
    library_editor_placed: (p, f) => `${f.number(p.count)} eingeordnet`,
    library_editor_nothing:
      "Noch passt nichts in deiner Bibliothek. Neue passende Aufnahmen landen hier.",
    library_editor_elsewhere: (p, f) =>
      f.plural(p.count, {
        one: `# weitere passt, bleibt aber in ${p.name}.`,
        other: `# weitere passen, bleiben aber in ${p.name}.`,
      }),
    library_editor_create: "Sammlung anlegen",
    library_editor_save: "Sammlung speichern",
    library_editor_name_needed: "Gib der Sammlung einen Namen.",
    library_editor_criteria_needed:
      "Füge einen Titelanfang, eine Kategorie oder eine Markierung hinzu.",
    library_editor_admin_only: "Nur Admins können Sammlungen ändern.",
    library_created: (p) => `Sammlung angelegt: ${p.name}`,
    library_saved: (p) => `${p.name} gespeichert`,
    library_save_failed: "Die Sammlung konnte nicht gespeichert werden",
    library_action_failed: "Das hat nicht geklappt. Versuch es gleich noch einmal.",
    library_title_scheduled: "Geplant",
    library_title_recording: "Aufnahme",
    library_editor_advanced: "Erweitert: Was hier hineingehört",
    library_editor_follows: (p) => `Folgt der Serienaufnahme „${p.name}“: ${p.summary}`,
    library_editor_unlink: "Stattdessen eigene Bedingungen verwenden",
    library_editor_unlinked: (p) => `${p.name} hat jetzt eigene Bedingungen`,
    library_editor_follows_conflict:
      "Diese Sammlung folgt einer Serienaufnahme. Verwende zuerst eigene Bedingungen und ändere sie dann.",
    library_follows_any_channel: "alle Sender",
    library_follows_starts: (p, f) =>
      `Titel beginnt mit ${f.list(p.values.map((value) => `„${value}“`))}`,
    library_follows_contains: (p, f) =>
      `Titel enthält ${f.list(p.values.map((value) => `„${value}“`))}`,
    library_follows_exactly: (p, f) =>
      `Titel lautet ${f.list(p.values.map((value) => `„${value}“`))}`,
    library_follows_regex: "Titel passt zu einem Muster",
    library_follows_category: (p, f) => `Kategorie ${f.list(p.values)}`,
    library_rerun_gaps: (p, f) => `Wiederholung wird ${p.day}, ${f.time(p.start)} aufgenommen`,
    library_rerun_looking: (p) => `Sucht bis ${p.day} nach einer Wiederholung`,
    library_rerun_none: "Keine Wiederholung gefunden",
    library_rerun_kept: "Wiederholung zusätzlich aufgenommen",
    library_rerun_protected: "Behalten, weil sie geschützt ist",
    library_replaces: (p) => `Ersetzt die lückenhafte Aufnahme vom ${p.day}`,
    library_keep_original: "Original behalten",
    library_kept_original: "Beide Aufnahmen bleiben",
    library_replaced: (p) => `${p.title} durch die Wiederholung vom ${p.day} ersetzt`,
    library_delete_record_again: "Löschen, bei Wiederholung neu aufnehmen",
    library_delete_stop_looking: "Löschen und nicht mehr nach Wiederholung suchen",
    library_record_repeat: (p, f) => `Wiederholung aufnehmen (${p.day}, ${f.time(p.start)})`,
    library_recording_repeat: (p) => `Die Wiederholung von ${p.title} wird aufgenommen`,
    // Recordings
    recordings_search: "Aufnahmen durchsuchen",
    recordings_tab_library: "Bibliothek",
    recordings_tab_problems: "Probleme",
    recordings_count: (p, f) =>
      f.plural(p.count, { zero: "Keine Aufnahmen", one: "# Aufnahme", other: "# Aufnahmen" }),
    recordings_group_collections: "Sammlungen & Serien",
    recordings_group_channel: "Nach Sender",
    recordings_group_date: "Nach Datum",
    recordings_filter_all: "Alle",
    recordings_filter_unwatched: "Nicht gesehen",
    recordings_filter_mine: "Meine",
    recordings_recording_now: "Nimmt gerade auf",
    recordings_time_left: (p, f) => `noch ${f.duration(p.seconds)}`,
    recordings_slot: (p, f) => `${f.day(p.start)} · ${f.timeRange(p.start, p.end)}`,
    recordings_by_hand: "Von Hand",
    recordings_empty: "Noch keine Aufnahmen",
    recordings_empty_hint: "Wähle eine Sendung im Programm und drücke Aufnehmen.",
    recordings_empty_hint_tv: "Wähle eine Sendung im Programm und halte OK, um sie aufzunehmen.",
    recordings_padding: (p, f) =>
      `${f.duration(p.beforeSeconds)} früher · ${f.duration(p.afterSeconds)} länger, falls es überzieht`,
    tv_library_unwatched_empty: "Du hast alles gesehen",
    // Offer to group a name that appears in several places (guide, library, series, TV)
    offer_title: (p, f) => `„${p.name}“ steht an ${f.number(p.count)} Stellen. Zusammenfassen?`,
    offer_name: "Name der Sammlung",
    offer_group: "Zusammenfassen",
    offer_decline: "Nein danke",
    offer_done: (p) => `Als „${p.name}“ zusammengefasst`,
    // When something starts, on cards and lines (whenLabel): day is the pill's.
    when_today: (p, f) => `Heute ${f.time(p.start)}`,
    when_tomorrow: (p, f) => `Morgen ${f.time(p.start)}`,
    when_later: (p, f) => `${p.day} ${f.time(p.start)}`,
  },
  samples: {
    library_delete_collection_title: { name: "Formel 1" },
    library_card_missing: { seconds: 2640 },
    library_storage_free: { free: "620 GB" },
    problem_unreachable: { from: sampleStart, to: sampleEnd, retries: 6 },
    problem_limit: { from: sampleStart, to: sampleEnd },
    problem_gap: { seconds: 120, from: sampleStart, to: sampleEnd },
    problem_missing_total: { gaps: 2, seconds: 240 },
    conflict_end_other: { title: "NBA", at: sampleEnd },
    path_season: { season: 3 },
    path_episode: { episode: 7, subtitle: "Der Anfang" },
    path_month: { year: 2026, month: 11 },
    path_airing: { start: sampleStart },
    path_film: { title: "Lola rennt", year: 1998 },
    move_done: { name: "Formel 1" },
    similar_title: { count: 4, name: "Formel 1" },
    similar_names: {
      titles: [
        "Live F1: Qualifying",
        "Live F1: Rennen",
        "Live F1: Rennen",
        "F1 Training",
        "F1 Pressekonferenz",
      ],
    },
    similar_moved: { count: 4, name: "Formel 1" },
    library_count: { count: 2 },
    library_tile_count: { count: 7 },
    library_tile_new: { count: 2 },
    library_no_match_title: { query: "Darts" },
    library_card_since: { channel: "Sky Sport F1", clock: "18:00", by: "Series recording" },
    library_card_day: { channel: "arte", day: "Sat 21" },
    library_card_recording: { title: "Rennen" },
    library_card_more: { title: "Rennen" },
    library_day_pill: { weekday: "mon", day: 23, today: false },
    library_row_details: { title: "Tagesschau" },
    library_row_series: { name: "Formel 1 live" },
    library_row_sub: { channel: "ZDF", by: "Series recording: Terra X" },
    library_resolve_intro: { count: 3, from: sampleStart, to: sampleEnd, capacity: 2 },
    library_resolve_intro_free: { count: 3, from: sampleStart, to: sampleEnd, free: 1 },
    library_resolve_intro_plain: { count: 3, from: sampleStart, to: sampleEnd },
    library_resolve_skip: { title: "Tagesschau" },
    library_resolve_skip_detail: { start: sampleStart, end: sampleEnd },
    library_resolve_end_detail: { keeps: 30, of: 60 },
    library_skipped_toast: { title: "Tagesschau" },
    library_shortened_toast: { title: "Rennen", at: sampleEnd },
    library_failed_title: { title: "Tatort: Schweigen ist Gold" },
    library_incomplete_title: { title: "2. Freies Training" },
    library_group_stats: { count: 12, fresh: 2 },
    library_scheduled_card: { when: "Sun 22 17:00" },
    library_season_empty: { season: "2025" },
    library_session_sub: { day: "Sat 21", clock: "15:00", length: "1 h" },
    library_delete_question: { size: "7.0 GB" },
    library_deleted: { title: "Rennen" },
    library_aired: { day: "Sat 21", start: sampleStart, end: sampleEnd },
    library_starts: { day: "Tue 24", start: sampleStart },
    library_length_so_far: { soFar: "42 min", of: "1 h 30 min" },
    library_recorded_by: { how: "By hand", person: "Kim" },
    library_keep_newest_events: { count: 3 },
    library_keep_newest: { count: 10 },
    library_keep_days: { days: 30 },
    library_editor_becomes: { path: "Formel 1 › 2026 › GP Katar › Qualifying" },
    library_editor_overlap: { name: "Formel 1", count: 2 },
    library_editor_placed: { count: 12 },
    library_editor_elsewhere: { count: 1, name: "Formel 1" },
    library_created: { name: "Der Pate" },
    library_saved: { name: "Formel 1" },
    library_editor_follows: {
      name: "Live F1",
      summary: "Sky Sport F1, titles starting with “Live F1:”",
    },
    library_editor_unlinked: { name: "Formel 1" },
    library_follows_starts: { values: ["Live F1:"] },
    library_follows_contains: { values: ["Qualifying", "Rennen"] },
    library_follows_exactly: { values: ["Tatort"] },
    library_follows_category: { values: ["Sport"] },
    library_rerun_gaps: { day: "Wed 25", start: sampleStart },
    library_rerun_looking: { day: "Sun 6" },
    library_replaces: { day: "Sun 22" },
    library_replaced: { title: "Tatort", day: "Wed 25" },
    library_record_repeat: { day: "Wed 25", start: sampleStart },
    library_recording_repeat: { title: "Tatort" },
    recordings_count: { count: 48 },
    recordings_time_left: { seconds: 5280 },
    recordings_slot: { start: sampleStart, end: sampleEnd },
    recordings_padding: { beforeSeconds: 300, afterSeconds: 3600 },
    offer_title: { name: "Live F1", count: 3 },
    offer_done: { name: "Live F1" },
    when_today: { start: sampleStart },
    when_tomorrow: { start: sampleStart },
    when_later: { day: "Sat 21", start: sampleStart },
  },
  sameInGerman: [
    "when_later",
    "path_film",
    "path_month",
    "library_count",
    "library_card_day",
    "library_row_details",
    "library_row_sub",
    "library_resolve_skip_detail",
    "library_session_sub",
    "library_aired",
    "library_recorded_by",
    "library_part_event",
  ],
});
