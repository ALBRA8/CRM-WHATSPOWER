/**
 * ToolRegistry — registro de tools con validación mínima de contrato.
 */

import { ValidationError } from "../core/errors.ts";
import type { ToolContract } from "./contract.ts";

export class ToolRegistry {
  private tools = new Map<string, ToolContract>();

  register(tool: ToolContract): void {
    if (!tool.name || tool.name.includes(" ")) {
      throw new ValidationError(`nombre de tool inválido: "${tool.name}"`);
    }
    if (!tool.permission) {
      throw new ValidationError(`tool ${tool.name} sin permiso declarado`);
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolContract | null {
    return this.tools.get(name) ?? null;
  }

  names(): string[] {
    return [...this.tools.keys()].sort();
  }

  list(): ToolContract[] {
    return [...this.tools.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
