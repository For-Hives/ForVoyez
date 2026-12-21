'use client'

import { useAuth } from '@clerk/nextjs'
import { RadioGroup } from '@headlessui/react'
import { ArrowUpRightIcon, CheckIcon } from '@heroicons/react/20/solid'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { getCustomerPortalUrl, getMySubscription, listPlans } from '@/app/actions/app/plans'
import { CheckoutButtonComponent } from '@/components/Dashboard/CheckoutButton.component'
import { SkeletonLoaderPricing } from '@/components/Skeletons/SkeletonLoaderPricing'
import { slug, track } from '@/helpers/analytics'
import { safePlanDescription } from '@/helpers/planDescription'
import {
	formatSaving,
	getAnnualSaving,
	getEnterpriseFeatures,
	getMaxAnnualSaving,
	getPlanFeatures,
} from '@/helpers/planFeatures'
import { sortPlans } from '@/helpers/sortPlans'

const frequencies = [
	{ priceSuffix: '/month', value: 'monthly', label: 'Monthly' },
	{
		priceSuffix: '/year',
		value: 'annually',
		label: 'Annually',
	},
]

export function ChangingPlansComponent() {
	const [plans, setPlans] = useState([])
	const [frequency, setFrequency] = useState(frequencies[0])
	const [isAnnually, setIsAnnually] = useState(false)
	const [currentSubscription, setCurrentSubscription] = useState(null)
	const [isSubscriptionChecked, setIsSubscriptionChecked] = useState(false)
	const [customerPortalUrl, setCustomerPortalUrl] = useState(null)
	const auth = useAuth()

	useEffect(() => {
		setIsAnnually(frequency.value === 'annually')
	}, [frequency])

	useEffect(() => {
		const fetchPlans = async () => {
			try {
				const plans = await listPlans()
				const sortedPlans = sortPlans(plans)
				setPlans(sortedPlans)
			} catch (error) {
				console.error('Error fetching plans:', error)
				// the user is left with the placeholders
				track('pricing-plans-error', { location: 'plans' })
			}
		}

		const fetchSubscription = async () => {
			try {
				const sub = await getMySubscription()
				if (sub) {
					setCurrentSubscription(sub)
					// only subscribers have a Lemon Squeezy customer portal
					await fetchCustomerPortalUrl()
				}
			} catch (error) {
				console.error('Error fetching subscription:', error)
			} finally {
				// a subscriber gets the portal buttons, not "Subscribe": wait for
				// the answer before showing the plans
				setIsSubscriptionChecked(true)
			}
		}

		const fetchCustomerPortalUrl = async () => {
			try {
				// null when the user never bought anything
				const url = await getCustomerPortalUrl()
				setCustomerPortalUrl(url)
			} catch (error) {
				console.error('Error fetching customer portal URL:', error)
			}
		}

		fetchPlans()
		fetchSubscription()
	}, [auth.userId])

	if (plans.length === 0 || !isSubscriptionChecked) {
		// Check if the plans or the subscription are still loading
		return (
			<div className={'py-20'} data-testid="plans-loading">
				<div className="mx-auto max-w-7xl px-6 lg:px-8">
					<div className="flex justify-center pb-20">
						<div
							className={'relative grid h-8 w-32 grid-cols-2 gap-x-1 rounded-full p-1 ring-1 ring-slate-200 ring-inset'}
						>
							<div className={'animate-pulse rounded-full bg-slate-200 px-2.5 py-1'} />
							<div className={'animate-pulse rounded-full bg-slate-50 px-2.5 py-1'} />
							<div
								className={'absolute -top-4 -right-8 h-6 w-16 animate-pulse rounded-full bg-slate-100 px-2.5 py-1'}
							/>
						</div>
					</div>
				</div>
				<div className={'flex w-full flex-col gap-8 md:grid md:grid-cols-2'}>
					{['first-plan', 'second-plan'].map(placeholderId => (
						<SkeletonLoaderPricing key={placeholderId} />
					))}
					<div className="col-span-2">
						<SkeletonLoaderPricing />
					</div>
				</div>
			</div>
		)
	}

	// one event per actual change, whether it came from a click or the keyboard
	function changeFrequency(option, via) {
		setFrequency(option)
		track('pricing-cycle-toggle', { cycle: option.value, location: 'plans', via })
	}

	// derived from the plans' credits and prices, see planFeatures
	const maxAnnualSaving = getMaxAnnualSaving(plans)

	return (
		<div className="py-20" data-testid="plans-section">
			<div className="mx-auto max-w-7xl px-6 lg:px-8">
				<div className="flex justify-center">
					<RadioGroup
						className="grid grid-cols-2 gap-x-1 rounded-full p-1 text-center text-xs leading-5 font-semibold ring-1 ring-slate-200 ring-inset"
						onChange={option => changeFrequency(option, 'toggle')}
						value={frequency}
					>
						<RadioGroup.Label className="sr-only">Payment frequency</RadioGroup.Label>
						{frequencies.map(option => (
							<RadioGroup.Option
								className={({ checked }) =>
									classNames(
										checked ? 'bg-forvoyez_orange-500 text-white' : 'text-slate-500',
										'relative cursor-pointer rounded-full px-2.5 py-1 transition-none'
									)
								}
								data-testid={`frequency-option-${option.value}`}
								key={option.value}
								value={option}
							>
								<div className={'transition-none'}>
									<span className={'transition-none'}>{option.label}</span>
									{option.value === 'annually' && maxAnnualSaving !== null ? (
										<div
											className={
												'border-forvoyez_orange-500 text-forvoyez_orange-500 absolute -top-7 -right-20 block rounded-full border bg-white/80 p-1 px-2.5 text-xs backdrop-blur-[2px] transition-none'
											}
											data-testid="annual-saving-badge"
										>
											Up&nbsp;to&nbsp;{formatSaving(maxAnnualSaving)}
											&nbsp;cheaper
										</div>
									) : null}
								</div>
							</RadioGroup.Option>
						))}
					</RadioGroup>
				</div>
				<div className="isolate mx-auto mt-10 grid max-w-md grid-cols-1 gap-8 lg:mx-0 lg:max-w-none lg:grid-cols-2">
					{/* biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Preserve the existing conditional behavior during the tooling migration. */}
					{plans.map(tier => {
						if (!isAnnually && tier.billingCycle === 'year') return null
						if (isAnnually && tier.billingCycle === 'month') return null
						if (!tier.billingCycle) return null

						const annualSaving = getAnnualSaving(tier, plans)

						return (
							<div
								className={classNames(
									tier.mostPopular && !currentSubscription
										? 'ring-forvoyez_orange-500 ring-2'
										: 'ring-1 ring-slate-200',
									'rounded-3xl p-8'
								)}
								data-testid={`plan-${tier.id}`}
								key={tier.id}
							>
								<div className="flex items-center justify-between gap-x-4">
									<h3
										className={classNames(
											tier.mostPopular && !currentSubscription ? 'text-forvoyez_orange-500' : 'text-slate-900',
											'text-lg leading-8 font-semibold'
										)}
										id={tier.id}
									>
										{tier.name}
									</h3>
									{tier.mostPopular && !currentSubscription ? (
										<p className="bg-forvoyez_orange-500/10 text-forvoyez_orange-500 rounded-full px-2.5 py-1 text-center text-xs leading-5 font-semibold">
											Most popular
										</p>
									) : null}
								</div>
								<p
									className="mt-4 text-sm leading-6 text-slate-600"
									dangerouslySetInnerHTML={{
										__html: safePlanDescription(tier.description),
									}}
								/>
								<p className="mt-6 flex items-baseline gap-x-1">
									<span className="text-4xl font-bold tracking-tight text-slate-900">
										{(tier.price / 100).toFixed(2).replace('.', ',')}€
									</span>
									<span className="text-sm leading-6 font-semibold text-slate-600">{frequency.priceSuffix}</span>
								</p>
								<p className={''}>Billed {isAnnually ? 'annually' : 'monthly'}</p>

								{currentSubscription && customerPortalUrl ? (
									<div>
										<Link
											aria-describedby={tier.id}
											className={classNames(
												(tier.mostPopular && !currentSubscription) || currentSubscription.planId === tier.id
													? 'bg-forvoyez_orange-500 text-white shadow-xs hover:bg-[#e05d45]'
													: 'text-forvoyez_orange-500 ring-forvoyez_orange-500/20 ring-1 ring-inset hover:ring-[#e05d45]/30',
												'focus-visible:outline-forvoyez_orange-500 mt-6 block w-full rounded-md px-3 py-2 text-center text-sm leading-6 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
											)}
											data-fv-event="plans-portal-click"
											data-fv-event-action={currentSubscription.planId === tier.id ? 'manage' : 'change'}
											data-fv-event-cycle={frequency.value}
											data-fv-event-plan={slug(tier.name)}
											data-testid={`manage-subscription-${tier.id}`}
											href={customerPortalUrl ?? ''}
										>
											{currentSubscription.planId === tier.id ? 'Manage my Subscription' : 'Change Plan'}
										</Link>
									</div>
								) : (
									<CheckoutButtonComponent
										analytics={{ cycle: frequency.value, kind: 'subscription', plan: slug(tier.name) }}
										aria-describedby={tier.id}
										className={classNames(
											tier.mostPopular
												? 'bg-forvoyez_orange-500 text-white shadow-xs hover:bg-[#e05d45]'
												: 'text-forvoyez_orange-500 ring-forvoyez_orange-500/20 ring-1 ring-inset hover:ring-[#e05d45]/30',
											'focus-visible:outline-forvoyez_orange-500 mt-6 block w-full rounded-md px-3 py-2 text-center text-sm leading-6 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
										)}
										data-testid={`subscribe-${tier.variantId}`}
										variantId={tier.variantId}
									>
										{tier.buttonText || 'Subscribe'}
									</CheckoutButtonComponent>
								)}
								<div className={'mt-2 flex items-center'}>
									{/* biome-ignore lint/style/noNestedTernary: Preserve the existing conditional behavior during the tooling migration. */}
									{annualSaving === null ? null : isAnnually ? (
										<span className="text-xs text-slate-500">
											<span className={'font-bold'}>{formatSaving(annualSaving)} cheaper</span> than monthly
										</span>
									) : (
										<button
											type="submit"
											className={'group m-0 flex gap-1 p-0'}
											data-testid="get-more-tokens-button"
											onClick={() => changeFrequency(frequencies[1], 'pay-annually')}
										>
											<span className="text-xs text-slate-500 underline group-hover:text-slate-700">
												Pay annually: <span className={'font-bold'}>{formatSaving(annualSaving)} cheaper</span>
											</span>
											<div className={'flex h-full items-center'}>
												<ArrowUpRightIcon className={'h-3 w-3 text-slate-600'} />
											</div>
										</button>
									)}
								</div>
								<ul className="mt-8 space-y-3 text-sm leading-6 text-slate-600">
									{getPlanFeatures(tier, plans).map(feature => (
										<li className="flex gap-x-3" key={feature}>
											<CheckIcon
												aria-hidden="true"
												className="text-forvoyez_orange-500 h-6 w-5 flex-none"
												data-testid={`feature-${feature}`}
											/>
											{feature}
										</li>
									))}
								</ul>
							</div>
						)
					})}
					<div className={'rounded-3xl p-8 ring-1 ring-slate-200 lg:col-span-2'} data-testid="plan-custom" key="custom">
						<div className="flex items-center justify-between gap-x-4">
							<h3 className={classNames('text-slate-900', 'text-lg leading-8 font-semibold')} id="custom">
								Entreprise
							</h3>
						</div>
						<p className="mt-4 text-sm leading-6 text-slate-600">
							Tailored for large-scale deployments and complex requirements.
						</p>
						<p className="mt-6 flex items-baseline gap-x-1">
							<span className="text-4xl font-bold tracking-tight text-slate-900">Custom</span>
							<span className="text-sm leading-6 font-semibold text-slate-600">{frequency.priceSuffix}</span>
						</p>
						<p className={''}>Billed {isAnnually ? 'annually' : 'monthly'}</p>
						<Link
							aria-describedby="custom"
							className={classNames(
								'text-forvoyez_orange-500 ring-forvoyez_orange-500/20 ring-1 ring-inset hover:ring-[#e05d45]/30',
								'focus-visible:outline-forvoyez_orange-500 mt-6 block rounded-md px-3 py-2 text-center text-sm leading-6 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
							)}
							data-fv-event="pricing-contact-click"
							data-fv-event-location="plans"
							data-testid="contact-us-link"
							href="/contact"
						>
							Contact Us
						</Link>
						<ul className="mt-8 space-y-3 text-sm leading-6 text-slate-600">
							{getEnterpriseFeatures(plans).map(feature => (
								<li className="flex gap-x-3" key={feature}>
									<CheckIcon
										aria-hidden="true"
										className="text-forvoyez_orange-500 h-6 w-5 flex-none"
										data-testid={`feature-${feature}`}
									/>
									{feature}
								</li>
							))}
						</ul>
					</div>
				</div>
				<p className={'mt-4 w-full text-right text-slate-600'}>
					(*), 1 credit correspond to 1 image description with ForVoyez API.
				</p>
			</div>
		</div>
	)
}

function classNames(...classes) {
	return classes.filter(Boolean).join(' ')
}
