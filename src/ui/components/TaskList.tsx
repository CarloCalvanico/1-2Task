import type { Task } from '../../domain/models';
import { buildTree, flattenNodes, type TaskNode } from '../../domain/views';
import { useApp } from '../hooks';
import { TaskItem } from './TaskItem';

export function TaskTree({
  nodes,
  showProject = false,
}: {
  nodes: TaskNode[];
  showProject?: boolean;
}) {
  const focusId = useApp((s) => s.focusId);
  const flat = flattenNodes(nodes);
  return (
    <ul className="task-list" role="list">
      {flat.map((n) => (
        <TaskItem
          key={n.task.id}
          task={n.task}
          depth={n.depth}
          hasChildren={n.children.length > 0}
          showProject={showProject}
          focused={focusId === n.task.id}
        />
      ))}
    </ul>
  );
}

export function TaskListFlat({
  tasks,
  showProject = true,
}: {
  tasks: Task[];
  showProject?: boolean;
}) {
  const focusId = useApp((s) => s.focusId);
  return (
    <ul className="task-list" role="list">
      {tasks.map((t) => (
        <TaskItem key={t.id} task={t} showProject={showProject} focused={focusId === t.id} />
      ))}
    </ul>
  );
}

export { buildTree };
