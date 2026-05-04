/**
 * Service Ticket System
 *
 * Tracks unresolved customer questions as tickets.
 * Lifecycle: open → in_progress → resolved/closed
 *
 * When the bot can't answer, a ticket is automatically created.
 * Admins resolve tickets by replying, and the user gets notified.
 */

import {
  assignTicket,
  closeTicket,
  createTicket,
  getTicket,
  listTickets,
  resolveTicket,
} from './db.ts';
import type { Intent, ServiceTicket, TicketStatus } from './types.ts';

export interface CreateTicketInput {
  sessionId: number;
  chatId: string;
  userIdHash: string;
  username?: string;
  question: string;
  intent: Intent;
}

/**
 * Create a new ticket for an unanswered question.
 */
export function openTicket(input: CreateTicketInput): number {
  const id = createTicket(
    input.sessionId,
    input.chatId,
    input.userIdHash,
    input.question,
    input.intent,
    input.username,
  );
  return id;
}

/**
 * Mark ticket as in_progress (admin started working on it).
 */
export function takeTicket(ticketId: number, adminUsername: string): void {
  assignTicket(ticketId, adminUsername);
}

/**
 * Resolve a ticket with an answer. This is the primary admin action.
 */
export function resolveTicketWithAnswer(ticketId: number, answer: string): ServiceTicket | null {
  resolveTicket(ticketId, answer);
  const ticket = getTicket(ticketId);
  if (!ticket) return null;
  return rowToTicket(ticket);
}

/**
 * Close a ticket without resolution (spam, duplicate, etc).
 */
export function dismissTicket(ticketId: number): void {
  closeTicket(ticketId);
}

/**
 * Get all tickets for a chat, optionally filtered by status.
 */
export function getTickets(chatId: string, status?: TicketStatus): ServiceTicket[] {
  return listTickets(chatId, status).map(rowToTicket);
}

/**
 * Get a single ticket by ID.
 */
export function getTicketById(ticketId: number): ServiceTicket | null {
  const row = getTicket(ticketId);
  if (!row) return null;
  return rowToTicket(row);
}

function rowToTicket(row: Record<string, unknown>): ServiceTicket {
  return {
    id: Number(row.id),
    sessionId: Number(row.session_id),
    chatId: String(row.chat_id),
    userIdHash: String(row.user_id_hash),
    username: row.username ? String(row.username) : undefined,
    question: String(row.question),
    intent: String(row.intent) as Intent,
    status: String(row.status) as TicketStatus,
    assignedTo: row.assigned_to ? String(row.assigned_to) : undefined,
    resolution: row.resolution ? String(row.resolution) : undefined,
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : undefined,
  };
}
