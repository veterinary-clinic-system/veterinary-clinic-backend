export enum PriorityColor {
  RED = 'RED',
  ORANGE = 'ORANGE',
  YELLOW = 'YELLOW',
  BLUE = 'BLUE',
  GREEN = 'GREEN',
}

export const PRIORITY_COLOR_SEVERITY: Record<PriorityColor, number> = {
  [PriorityColor.RED]: 0,
  [PriorityColor.ORANGE]: 1,
  [PriorityColor.YELLOW]: 2,
  [PriorityColor.BLUE]: 3,
  [PriorityColor.GREEN]: 4,
};
