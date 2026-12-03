// bb-plugin-rich-threads — frontend entry.
//
// Registers a replacement for the sidebar thread list: a Cursor-style list
// where every row shows the thread title plus project, branch, PR badge, and
// relative time. The list component loads lazily; this entry stays small.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const RichThreadList = experimental_lazy(() =>
  import("./ui/rich-thread-list.js").then((module) => ({
    default: module.RichThreadList,
  })),
);

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "rich-list",
    title: "Rich Threads",
    description:
      "Cursor-style thread list: project, branch, PR badge, and relative time on every row, with grouping and filters.",
    component: RichThreadList,
  });
});
