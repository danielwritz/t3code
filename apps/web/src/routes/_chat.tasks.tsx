import { createFileRoute } from "@tanstack/react-router";
import { DuetTasksPage } from "../components/tasks/DuetTasksPage";

export const Route = createFileRoute("/_chat/tasks")({
  validateSearch: (raw): { task?: string } =>
    typeof raw.task === "string" ? { task: raw.task.slice(0, 200) } : {},
  component: DuetTasksPage,
});
