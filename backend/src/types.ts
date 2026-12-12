export type UserRole = 'admin' | 'teamlead' | 'user';
export type UserVisibility = 'self_only' | 'team_masked' | 'team_full';
export type SpecialLeaveStatus = 'pending' | 'approved' | 'rejected';
export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type LeaveRequestType = 'U' | 'SU';
export type LeaveRequestKind = 'leave' | 'cancel';
export type LeaveRoutingTarget = 'teamlead' | 'admin';

export interface Team {
  id: number;
  name: string;
  memberCount?: number;
  teamleadCount?: number;
  createdAt: string;
}

export interface GroupConflictSummary {
  teamName: string | null;
  groupSize: number;
  totalConflictingMembers: number;
  confirmedLeaveCount: number;
  plannedLeaveCount: number;
  sickCount: number;
  maxAbsentOnSingleDay: number;
}

export interface LeaveRequest {
  id: number;
  personId: number;
  personName: string;
  teamId: number | null;
  teamName: string | null;
  requestedByUserId: number;
  requestedByUsername: string;
  routingTarget: LeaveRoutingTarget;
  requestKind: LeaveRequestKind;
  parentRequestId: number | null;
  startDate: string;
  endDate: string;
  dates: string[];
  dayCount: number;
  requestType: LeaveRequestType;
  halfDay: boolean;
  status: LeaveRequestStatus;
  employeeNote: string;
  adminNote: string;
  decidedByUsername: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  createdAt: string;
  canCurrentUserDecide?: boolean;
  hasPendingCancelRequest?: boolean;
  groupConflicts?: GroupConflictSummary | null;
}

export interface AuditLogEntry {
  id: number;
  actorUserId: number | null;
  actorUsername: string;
  action: string;
  targetPersonId: number | null;
  targetPersonName: string | null;
  summary: string;
  createdAt: string;
}

export interface CloudUser {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  personId: number | null;
  personName: string | null;
  teamId: number | null;
  teamName: string | null;
  additionalTeamIds: number[];
  visibility: UserVisibility;
  canEditSelf: boolean;
  canManageTeam: boolean;
  mustChangePassword: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface Person {
  id: number;
  name: string;
  role: string;
  isSelf: boolean;
  teamId: number | null;
  teamName: string | null;
  additionalTeamIds?: number[];
  defaultVacationDays: number;
  sortOrder: number;
  createdAt: string;
}

export interface TeamGroupMember {
  personId: number;
  userId: number | null;
  name: string;
  username: string | null;
  email: string;
  role: UserRole | null;
  jobRole: string;
  isPrimary: boolean;
}

export interface TeamGroupCandidate {
  personId: number;
  userId: number | null;
  name: string;
  username: string | null;
  email: string;
  hasPrimaryTeam: boolean;
}

export interface TeamGroupOverviewPayload {
  team: Team;
  members: TeamGroupMember[];
  unassignedPool: TeamGroupCandidate[];
}

export interface Category {
  id: number;
  name: string;
  shortCode: string;
  color: string;
  sortOrder: number;
  isSensitive?: boolean;
  isSystemMasked?: boolean;
}

export interface Entry {
  id: number;
  personId: number;
  date: string;
  categoryId: number | null;
  note: string;
  dayFraction?: number; // 0.5 or 1
  approvedByName?: string;
  approvalNote?: string;
  approvedRequestId?: number | null;
}

export interface BatchEntryInput {
  personId: number;
  date: string;
  categoryId: number | null;
  note?: string | null;
  dayFraction?: number | null;
  approvedByName?: string | null;
  approvalNote?: string | null;
  approvedRequestId?: number | null;
}

export interface VacationAllowance {
  personId: number;
  year: number;
  annualDays: number;
  carryoverDays: number;
  specialLeaveStatus: SpecialLeaveStatus;
  specialLeaveNote: string;
}

export interface YearDataPayload {
  entries: Entry[];
  allowances: VacationAllowance[];
  prevYearRemaining: Record<number, number>;
}

export interface CloudBootstrapPayload {
  companyName: string;
  user: CloudUser;
  settings: Record<string, string>;
  teams: Team[];
  people: Person[];
  categories: Category[];
  entries: Entry[];
  allowances: VacationAllowance[];
  prevYearRemaining: Record<number, number>;
  pendingLeaveRequestsCount?: number;
}

export const MASKED_ABSENCE_CATEGORY: Category = {
  id: -1,
  name: 'Abwesend',
  shortCode: 'ABW',
  color: '#64748B',
  sortOrder: 9999,
  isSensitive: false,
  isSystemMasked: true,
};
