import { useOutletContext } from 'react-router-dom';
import type { ILedger, IPriceGuide, ITrade } from '../../shared/ledger';
export * from '../../shared/ledger';
export interface ILedgerContext {
  data: ILedger; revision: number; busy: boolean;
  saveTrade: (row: ITrade) => Promise<boolean>;
  saveGuide: (row: IPriceGuide) => Promise<boolean>;
  removeTrade: (row: ITrade) => Promise<boolean>;
  removeGuide: (row: IPriceGuide) => Promise<boolean>;
}
export const useLedger = () => useOutletContext<ILedgerContext>();
