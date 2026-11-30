import type {deliveryZhCN} from './resources.delivery.zh-CN';
export const deliveryEn: Record<keyof typeof deliveryZhCN,string> = {
  historical:'Viewing a historical delivery. The status above belongs to the latest delivery.', runDisabled:'Enable Agent Runtime to link a run.',
  title:'Delivery and review', draft:'No delivery yet', submitted:'Awaiting review', accepted:'Accepted', rejected:'Changes requested', reopened:'Reopened',
  help:'Report the change and each acceptance check, then review against the task criteria. This does not execute code or publish changes.',
  claims:'Check outcomes and external links are supplied by the reporter. The platform has not independently run these tests or verified external content.',
  new:'Submit a delivery report', summary:'Change summary', criterion:'Acceptance check', outcome:'Reported outcome', evidence:'Method and evidence',
  passed:'Reported passed', failed:'Reported failed', not_run:'Not checked', addCheck:'Add check', remove:'Remove',
  artifacts:'Artifacts and versions', label:'Name', url:'HTTPS link', version:'Version or commit (optional)', addArtifact:'Add artifact',
  attachRun:'Link an Agent run', mateId:'Agent ID', taskId:'Runtime task ID', runId:'Run ID', runUnavailable:'The run cannot currently be verified. Restore access or service and retry.',
  runStatus:'Current Runtime status', runNote:'A completed run does not establish that acceptance criteria were met.',
  reason:'Review notes or reason for reopening', confirm:'I have checked this delivery against the task acceptance criteria and confirm the following decision.',
  accept:'Accept delivery', reject:'Request changes', reopen:'Reopen', history:'Delivery and review history', view:'View this delivery',
  refresh:'Refresh', more:'Earlier history', latest:'Latest delivery', loading:'Loading delivery records…', error:'The delivery operation could not be completed. Refresh to check its status. Unsubmitted text remains in this form.',
  conflict:'The record changed or this action is not allowed in the current state. Refresh and retry.', missing:'This delivery is not accessible. Refresh the report.',
  submit:'Submit report', cancel:'Cancel', actor:'Recorded through', portal:'Workspace user', mcp:'MCP Agent', runtime:'Agent Runtime'
};
