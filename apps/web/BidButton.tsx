"use client";

import { useEffect, useMemo, useState } from "react";
import { getStoredWallet, subscribeToWallet } from "./WalletConnect";
import { getMinimumBidUsdc, OPENING_BID_USDC } from "./lib/bid-rules";
import { claimUsdcBidRefund, depositUsdcBidEscrow } from "./lib/solana-payment";
import { getSolscanTransactionUrl } from "./lib/solscan";
import { trackVerifiedBid } from "./lib/campaign-tracking";

type Props = {
  currentHighestEffectiveBid: number;
  auctionId: string;
  escrowEnabled: boolean;
  escrowUnavailableReason?: string;
};

type PendingPayment = {
  auctionId: string;
  amountUsdc: number;
  wallet: string;
  paymentSignature: string;
  escrowPda: string;
  escrowNonce: string;
  auctionPda: string;
  sequence: number;
};

type RefundRecord = {
  auction_id: string;
  amount_usdc: number | string;
  escrow_pda: string;
  programId: string;
  sequence: number;
  refundable: boolean;
};

const PENDING_PAYMENT_KEY = "attention-bid-pending-payment";
const LARGE_BID_CONFIRMATION_USDC = 100;

export default function BidButton({
  currentHighestEffectiveBid,
  auctionId,
  escrowEnabled,
  escrowUnavailableReason,
}: Props) {
  const minimumBid = useMemo(
    () => getMinimumBidUsdc(currentHighestEffectiveBid, 1),
    [currentHighestEffectiveBid]
  );
  const [amount, setAmount] = useState(String(minimumBid));
  const [wallet, setWallet] = useState("");
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"info" | "success" | "error">("info");
  const [receiptSignature, setReceiptSignature] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);

  useEffect(() => {
    setWallet(getStoredWallet());
    return subscribeToWallet(setWallet);
  }, []);

  useEffect(() => {
    setAmount(String(minimumBid));
  }, [minimumBid]);

  useEffect(() => {
    try {
      const storedPayment = window.localStorage.getItem(PENDING_PAYMENT_KEY);
      if (!storedPayment) return;

      const parsed = JSON.parse(storedPayment) as PendingPayment;
      if (
        parsed.wallet === wallet &&
        parsed.paymentSignature
      ) {
        setPendingPayment(parsed);
      }
    } catch {
      window.localStorage.removeItem(PENDING_PAYMENT_KEY);
    }
  }, [auctionId, wallet]);

  useEffect(() => {
    if (!wallet || !escrowEnabled) {
      setRefunds([]);
      return;
    }
    let cancelled = false;
    fetch("/api/bid/refunds", { cache: "no-store" })
      .then((response) => response.json())
      .then((result) => {
        if (!cancelled && result.success) {
          setRefunds((result.refunds ?? []).filter((row: RefundRecord) => row.refundable));
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [wallet, escrowEnabled]);

  function setStatus(
    nextMessage: string,
    nextType: "info" | "success" | "error" = "info",
    signature = ""
  ) {
    setMessage(nextMessage);
    setMessageType(nextType);
    setReceiptSignature(signature);
  }

  function getFriendlyBidError(error: unknown) {
    const rawMessage = error instanceof Error ? error.message : String(error ?? "");
    const message = rawMessage.toLowerCase();

    if (message.includes("user rejected") || message.includes("rejected the request")) {
      return "Bid canceled. No USDC was sent.";
    }

    if (message.includes("not enough sol") || message.includes("does not have enough sol")) {
      return rawMessage;
    }

    if (message.includes("not enough usdc") || message.includes("not enough tokens")) {
      return rawMessage;
    }

    if (message.includes("insufficient")) {
      return "Your wallet does not have enough SOL for fees/account rent or enough USDC for this bid.";
    }

    if (message.includes("usdc token account")) {
      return "This wallet does not have Solana USDC yet. Add USDC on Solana, then try again.";
    }

    if (
      message.includes("403") ||
      message.includes("access forbidden") ||
      message.includes("failed to get info about account")
    ) {
      return "The Solana connection could not complete the payment check. Please try again in a moment.";
    }

    if (message.includes("blockhash") || message.includes("timeout")) {
      return "The Solana network took too long to respond. Please try the bid again.";
    }

    if (message.includes("preflight failed before phantom opened")) {
      return rawMessage;
    }

    if (rawMessage.startsWith("Missing NEXT_PUBLIC_")) {
      return "Solana payments are not fully configured yet. Please contact support.";
    }

    return rawMessage || "Could not complete the USDC bid.";
  }

  async function placeBid(bidAmount = Number(amount)) {
    setStatus("");

    if (!wallet) {
      setStatus("Connect Phantom before placing a USDC bid.", "error");
      return;
    }

    if (
      !Number.isFinite(bidAmount) ||
      bidAmount < minimumBid
    ) {
      setStatus(
        `Enter a bid of at least ${minimumBid.toFixed(2)} USDC.`,
        "error"
      );
      return;
    }

    if (
      bidAmount >= LARGE_BID_CONFIRMATION_USDC &&
      !window.confirm(
        `This will lock ${bidAmount.toFixed(2)} USDC in the auction escrow. Only the winning bid is paid; losing deposits are returned. Continue?`
      )
    ) {
      setStatus("Bid canceled. No USDC was sent.");
      return;
    }

    setIsSubmitting(true);

    try {
      setStatus("Approve the USDC escrow deposit in Phantom...");
      const escrow = await depositUsdcBidEscrow({
        amountUsdc: bidAmount,
        wallet,
        auctionId,
      });

      const payment = {
        auctionId,
        amountUsdc: bidAmount,
        wallet,
        ...escrow,
      };
      window.localStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(payment));
      setPendingPayment(payment);
      await recordPayment(payment);
    } catch (error) {
      setStatus(getFriendlyBidError(error), "error");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function recordPayment(payment: PendingPayment) {
    setStatus("USDC locked in escrow. Verifying on Solana...", "info", payment.paymentSignature);

    try {
      const res = await fetch("/api/bid", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payment),
      });

      const result = await res.json().catch(() => ({}));

      if (!res.ok || !result.success) {
        setStatus(
          `${result.message ?? "Could not verify this bid."} Your receipt is saved; retry verification without sending again.`,
          "error",
          payment.paymentSignature
        );
        return;
      }

      window.localStorage.removeItem(PENDING_PAYMENT_KEY);
      setPendingPayment(null);
      trackVerifiedBid(result);
      setStatus(result.message ?? "Escrow deposit verified and bid recorded.", "success", payment.paymentSignature);
      window.setTimeout(() => window.location.reload(), 1400);
    } catch (error) {
      setStatus(
        `${getFriendlyBidError(error)} Your receipt is saved; retry verification without sending again.`,
        "error",
        payment.paymentSignature
      );
    }
  }

  async function retryPendingPayment() {
    if (!pendingPayment) return;

    setIsSubmitting(true);
    try {
      await recordPayment(pendingPayment);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function claimRefund(refund: RefundRecord) {
    setIsSubmitting(true);
    setStatus("Approve the refund recovery in Phantom...");
    try {
      const signature = await claimUsdcBidRefund({
        wallet,
        programId: refund.programId,
        sequence: refund.sequence,
        escrowPda: refund.escrow_pda,
      });
      const response = await fetch("/api/bid/refunds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escrowPda: refund.escrow_pda, signature }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.message ?? "Refund could not be verified.");
      setRefunds((current) => current.filter((row) => row.escrow_pda !== refund.escrow_pda));
      setStatus(`${Number(refund.amount_usdc).toFixed(2)} USDC was returned to your wallet.`, "success", signature);
    } catch (error) {
      setStatus(getFriendlyBidError(error), "error");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="bid-card">
      <span className="eyebrow">Place your bid</span>
      <p className="hint">
        Every verified USDC escrow bid competes at face value. Token-based bid
        power is paused while AdBidCoin prepares its own future utility.
      </p>
      {!escrowEnabled && (
        <p className="form-message info">
          Wallet bidding is temporarily unavailable while the Solana escrow program is deployed and audited. {escrowUnavailableReason}
        </p>
      )}
      <div className="quick-bids">
        {(currentHighestEffectiveBid > 0
          ? [minimumBid, minimumBid + 1, minimumBid + 5, minimumBid + 10]
          : [OPENING_BID_USDC, 1, 5, 10]
        ).map((value) => {
          const bidAmount = Math.round(value * 100) / 100;

          return (
            <button
              key={bidAmount}
              className="quick-bid-button"
              onClick={() => placeBid(bidAmount)}
              disabled={isSubmitting || !escrowEnabled}
            >
              {bidAmount.toFixed(2)}
              <span>USDC</span>
            </button>
          );
        })}
      </div>

      <label className="bid-input">
        <span>Custom amount</span>
        <input
          type="number"
          min={minimumBid}
          step="0.01"
          placeholder="Enter USDC amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>

      <button
        className="primary-button"
        onClick={() => placeBid()}
        disabled={isSubmitting || !wallet || !escrowEnabled}
      >
        {isSubmitting ? "Processing USDC..." : "Place bid"}
      </button>

      <p className="hint">
        {currentHighestEffectiveBid > 0
          ? `The next bid must be at least ${minimumBid.toFixed(2)} USDC.`
          : `Opening bid starts at ${OPENING_BID_USDC.toFixed(2)} USDC.`}
      </p>
      <p className="fine-print">
        Only the winning bid is paid to AdBidCoin. Losing USDC escrows are
        returned automatically after settlement.
      </p>
      {pendingPayment && (
        <button
          className="ghost-button recovery-button"
          onClick={retryPendingPayment}
          disabled={isSubmitting}
        >
          Retry saved payment verification
        </button>
      )}
      {refunds.map((refund) => (
        <button
          key={refund.escrow_pda}
          className="ghost-button recovery-button"
          onClick={() => claimRefund(refund)}
          disabled={isSubmitting}
        >
          Recover {Number(refund.amount_usdc).toFixed(2)} USDC losing-bid refund
        </button>
      ))}
      {message && (
        <div className={`form-message ${messageType}`} role="status">
          <p>{message}</p>
          {receiptSignature && (
            <a
              href={getSolscanTransactionUrl(receiptSignature)}
              target="_blank"
              rel="noreferrer"
            >
              View transaction
            </a>
          )}
        </div>
      )}
    </section>
  );
}
