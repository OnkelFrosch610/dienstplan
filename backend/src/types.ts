export type UserRole = 'admin' | 'user';
export type UserVisibility = 'self_only' | 'team_masked' | 'team_full';
export type SpecialLeaveStatus = 'pending' | 'approved' | 'rejected';

export interface CloudUser {
  id: number;
  username: string;
  role: UserRole;
  personId: number | null;
  personName: string | null;
  visibility: UserVisibility;
  canEditSelf: boolean;
  mustChangePassword: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface Person {
  id: number;
  name: string;
  role: string;
  isSelf: boolean;
  defaultVacationDays: number;
  sortOrder: number;
  createdAt: string;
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
}

export interface BatchEntryInput {
  personId: number;
  date: string;
  categoryId: number | null;
  note?: string | null;
  dayFraction?: number | null;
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
  people: Person[];
  categories: Category[];
  entries: Entry[];
  allowances: VacationAllowance[];
  prevYearRemaining: Record<number, number>;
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
