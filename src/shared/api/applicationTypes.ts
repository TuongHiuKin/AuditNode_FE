export const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";

export interface ApplicationLabel {
  key: string;
  value: string;
}

export interface ApplicationDeployment {
  portMappingId: string;
  id: string;
  hostname: string;
  ipAddress: string;
  portNumber: number;
  protocol: string;
}

export interface ApplicationResponse {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: ApplicationDeployment[];
  labels: ApplicationLabel[];
}

export interface CreateApplicationRequest {
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk?: string;
  icon?: string;
  techStack?: string;
  labels: ApplicationLabel[];
  deployment?: {
    serverId: string;
    portNumber: number;
    protocol: string;
  };
}

export interface UpdateApplicationRequest {
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  labels: ApplicationLabel[] | null;
  portMappingId?: string;
  serverId?: string;
  portNumber?: number;
}

export interface MigrateApplicationRequest {
  portMappingId: string;
  serverId: string;
  portNumber: number;
}

/** One deployment the user asks to move to the target server. */
export interface MoveDeploymentItemRequest {
  portMappingId: string;
  portNumber: number;
}

export interface MoveDeploymentsRequest {
  targetServerId: string;
  items: MoveDeploymentItemRequest[];
}

/** One deployment of a move answer, with the conflict the server found for it. */
export interface MoveDeploymentItemResult {
  portMappingId: string;
  applicationId: string;
  applicationName: string;
  currentServerId: string;
  currentServerHostname: string;
  currentPort: number;
  targetPort: number;
  conflict: string | null;
  conflictApplicationName: string | null;
}

export interface MoveDeploymentsResult {
  items: MoveDeploymentItemResult[];
}

export interface ApplicationFilters {
  labelKey?: string;
  labelValue?: string;
}

export function isNonEmptyIdentifier(value: string | null | undefined): value is string {
  return !!value && value !== EMPTY_GUID;
}
